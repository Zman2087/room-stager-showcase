// Rate limits (Workers rate-limiting binding), plan caps and the global daily spend cap (D1 ledger).

import { problem } from './http.js';

/** Start of the current day or month in Sydney time, as epoch ms. */
export function sydneyStart(unit, now = Date.now()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZoneName: 'longOffset',
    })
      .formatToParts(new Date(now))
      .map((p) => [p.type, p.value]),
  );
  // "GMT+11:00" / "GMT+10:00" (Sydney is never west of UTC, but parse the sign anyway)
  const tz = String(parts.timeZoneName || 'GMT+10:00');
  const sign = tz.charAt(3) === '-' ? -1 : 1;
  const offsetMin = sign * (Number(tz.slice(4, 6) || 10) * 60 + Number(tz.slice(7, 9) || 0));
  const day = unit === 'month' ? 1 : Number(parts.day);
  const start = Date.UTC(Number(parts.year), Number(parts.month) - 1, day) - offsetMin * 60_000;
  // At a daylight-saving change the offset at `now` can differ from the offset at midnight by an hour.
  // That shifts the boundary by at most an hour twice a year, which is fine for caps.
  return start;
}

/** Per-key limit from a [[ratelimits]] binding. Missing binding (local tests) = allowed. */
export async function rateOk(binding, key) {
  if (!binding || typeof binding.limit !== 'function') return true;
  try {
    return (await binding.limit({ key: String(key) })).success;
  } catch {
    return true;
  } // fail open on the per-minute limit; the D1 caps below still apply
}

const EPS = 1e-9; // sums of 0.05 drift in floating point; don't refuse the call that lands exactly on a cap
const BILLABLE = "('ok', 'pending', 'unknown')"; // pending (in flight) and unknown rows count toward every cap
// Spend caps also count failed rows whose cost was kept because the upstream may have billed them.
const SPENT = `(status IN ${BILLABLE} OR cost_usd > 0)`;

/** The caps that apply to this agency, from D1 columns and env defaults. */
export function caps(env, auth) {
  return {
    stage: Number(auth.cap),
    shop: Number(auth.shopCap ?? env.SHOP_MONTHLY_CAP ?? 100),
    vision: Number(env.VISION_MONTHLY_UNITS ?? 300), // image-search crops per agency per month
    globalDaily: Number(env.DAILY_SPEND_CAP_USD || 10),
    agencyDaily: Number(env.AGENCY_DAILY_USD || 3),
  };
}

/**
 * Reserve a 'pending' ledger row only if every cap still has room, in ONE statement, so concurrent
 * requests can't all pass a check before any of them inserts (SQLite runs each statement atomically):
 *  - the agency's monthly units for this kind (stage: monthly_image_cap, shop: monthly_shop_cap/default,
 *    vision: VISION_MONTHLY_UNITS crops). Stage and shop rows are 1 unit each.
 *  - the agency's share of today's spend (AGENCY_DAILY_USD), so one agency can't drain the shared cap
 *  - the global daily spend cap (DAILY_SPEND_CAP_USD)
 * Returns { id, used, cap } or { error: Response }.
 */
export async function reserve(env, auth, kind, cost, meta = {}, units = 1) {
  const now = Date.now();
  const monthStart = sydneyStart('month', now);
  const dayStart = sydneyStart('day', now);
  const c = caps(env, auth);
  const cap = kind === 'stage' ? c.stage : kind === 'vision' ? c.vision : c.shop;
  const n = Math.max(1, Math.floor(Number(units) || 1));
  const [ins, count] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO usage (agency_id, user_id, kind, status, cost_usd, style, room, created_at, units)
       SELECT ?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?13
        WHERE (SELECT COALESCE(SUM(units), 0) FROM usage
                WHERE agency_id = ?1 AND kind = ?3 AND status IN ${BILLABLE} AND created_at >= ?8) + ?13 <= ?9
          AND (SELECT COALESCE(SUM(cost_usd), 0) FROM usage
                WHERE agency_id = ?1 AND ${SPENT} AND created_at >= ?10) + ?4 <= ?11
          AND (SELECT COALESCE(SUM(cost_usd), 0) FROM usage
                WHERE ${SPENT} AND created_at >= ?10) + ?4 <= ?12
       RETURNING id`,
    ).bind(
      auth.agencyId,
      auth.userId,
      kind,
      cost,
      meta.style ?? null,
      meta.room ?? null,
      now,
      monthStart,
      cap,
      dayStart,
      c.agencyDaily + EPS,
      c.globalDaily + EPS,
      n,
    ),
    env.DB.prepare(
      `SELECT COALESCE(SUM(units), 0) AS n FROM usage WHERE agency_id = ? AND kind = ? AND status IN ${BILLABLE} AND created_at >= ?`,
    ).bind(auth.agencyId, kind, monthStart),
  ]);
  const used = count.results[0].n;
  const id = ins.results[0]?.id;
  if (id !== undefined) return { id, used, cap };
  return { error: await overCap(env, auth, kind, cost, { used: used + n - 1, cap, dayStart, c }) };
}

/** Which cap refused the reservation, for the message. Read-only; the decision was already made atomically. */
async function overCap(env, auth, kind, cost, { used, cap, dayStart, c }) {
  if (used >= cap) {
    if (kind === 'vision')
      return problem(
        402,
        'image-search-limit',
        `You've used all ${cap} item image searches in your plan this month.`,
        { used: Math.min(used, cap), limit: cap },
      );
    return kind === 'stage'
      ? problem(402, 'plan-limit', `You've used all ${cap} images in your plan this month.`, {
          used,
          limit: cap,
        })
      : problem(
          402,
          'search-limit',
          `You've used all ${cap} shop-the-look searches in your plan this month.`,
          { used, limit: cap },
        );
  }
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM usage WHERE agency_id = ? AND ${SPENT} AND created_at >= ?`,
  )
    .bind(auth.agencyId, dayStart)
    .first();
  if (row.usd + cost > c.agencyDaily + EPS) {
    return problem(
      402,
      'daily-limit',
      "Your agency has reached today's limit. It resets at midnight (Sydney time).",
    );
  }
  return problem(
    503,
    'busy',
    "Room Stager has reached today's limit. Try again tomorrow, or contact the person who set up your account.",
  );
}

/**
 * True when the upstream may have charged for a failed call: it answered with HTTP 200 but nothing usable
 * (a blocked or empty reply, bad JSON), or we stopped waiting after sending it. Network errors before a
 * response and HTTP 4xx/5xx are not billed.
 */
export const mayBeBilled = (e) => e?.status === 200 || e?.kind === 'timeout';

/**
 * Settle a reserved row. A failure never counts toward the agency's monthly units, but if the upstream may
 * have billed it (`billed`), its cost is kept so the daily spend caps still see the money.
 */
export function settle(env, id, ok, billed = false) {
  if (ok) return env.DB.prepare("UPDATE usage SET status = 'ok' WHERE id = ?").bind(id).run();
  return billed
    ? env.DB.prepare("UPDATE usage SET status = 'error' WHERE id = ?").bind(id).run()
    : env.DB.prepare("UPDATE usage SET status = 'error', cost_usd = 0 WHERE id = ?").bind(id).run();
}

/** GET /api/usage */
export async function usageView(env, auth) {
  const start = sydneyStart('month');
  const rows = await env.DB.prepare(
    `SELECT kind, COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS usd FROM usage
      WHERE agency_id = ? AND status IN ${BILLABLE} AND created_at >= ? GROUP BY kind`,
  )
    .bind(auth.agencyId, start)
    .all();
  const by = Object.fromEntries(rows.results.map((r) => [r.kind, r]));
  const used = by.stage?.n || 0;
  return {
    used,
    limit: auth.cap,
    remaining: Math.max(0, auth.cap - used),
    period: 'this month',
    periodStart: new Date(start).toISOString(),
    searches: by.shop?.n || 0,
    searchLimit: caps(env, auth).shop,
  };
}

export const tooFast = () =>
  problem(429, 'rate-limited', "That's a lot in a short time. Wait a minute and try again.");
