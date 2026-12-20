import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:workers';
import { reserve, settle } from '../../worker/limits.js';
import { deleteAccount } from '../../worker/auth.js';
import { seed } from './helpers.js';

const authFor = (s, cap, shopCap = null) => ({
  userId: s.userId,
  agencyId: s.agencyId,
  cap,
  shopCap,
});
const count = async (agencyId, kind) =>
  (
    await env.DB.prepare('SELECT COUNT(*) AS n FROM usage WHERE agency_id = ? AND kind = ?')
      .bind(agencyId, kind)
      .first()
  ).n;

describe('atomic reservations', () => {
  it('concurrent stage reservations never exceed the monthly cap', async () => {
    const s = await seed({ cap: 3 });
    const auth = authFor(s, 3);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => reserve(env, auth, 'stage', 0.01)),
    );
    expect(results.filter((r) => r.id !== undefined)).toHaveLength(3);
    expect(results.filter((r) => r.error?.status === 402)).toHaveLength(9);
    expect(await count(s.agencyId, 'stage')).toBe(3);
  });

  it('concurrent reservations never exceed the global daily spend cap', async () => {
    const s = await seed({ cap: 1000 });
    const saved = env.DAILY_SPEND_CAP_USD;
    const before = (
      await env.DB.prepare(
        "SELECT COALESCE(SUM(cost_usd),0) AS usd FROM usage WHERE status IN ('ok','pending','unknown') OR cost_usd > 0",
      ).first()
    ).usd;
    env.DAILY_SPEND_CAP_USD = String(before + 0.5); // room for exactly 5 at 0.1
    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => reserve(env, authFor(s, 1000), 'stage', 0.1)),
      );
      expect(results.filter((r) => r.id !== undefined)).toHaveLength(5);
      expect(results.filter((r) => r.error?.status === 503)).toHaveLength(5);
    } finally {
      env.DAILY_SPEND_CAP_USD = saved;
      await env.DB.prepare('DELETE FROM usage WHERE agency_id = ?').bind(s.agencyId).run();
    }
  });

  it('a failed call the upstream may have billed keeps its cost for the spend caps, not the unit cap', async () => {
    const s = await seed({ cap: 1 });
    const saved = env.AGENCY_DAILY_USD;
    env.AGENCY_DAILY_USD = '0.15';
    try {
      const a = await reserve(env, authFor(s, 1), 'stage', 0.1);
      await settle(env, a.id, false, true); // e.g. a 200 reply with no image
      const row = await env.DB.prepare('SELECT status, cost_usd FROM usage WHERE id = ?')
        .bind(a.id)
        .first();
      expect(row).toEqual({ status: 'error', cost_usd: 0.1 });
      // The unit cap (1 image) is free again, but the agency's spend (0.1 + 0.1 > 0.15) is not.
      expect((await reserve(env, authFor(s, 1), 'stage', 0.1)).error.status).toBe(402);
      expect((await reserve(env, authFor(s, 1), 'stage', 0.05)).id).toBeDefined();
      const b = await reserve(env, authFor(s, 5), 'stage', 0.0);
      await settle(env, b.id, false, false); // not billed: cost zeroed
      expect(
        (await env.DB.prepare('SELECT cost_usd FROM usage WHERE id = ?').bind(b.id).first())
          .cost_usd,
      ).toBe(0);
    } finally {
      env.AGENCY_DAILY_USD = saved;
      await env.DB.prepare('DELETE FROM usage WHERE agency_id = ?').bind(s.agencyId).run();
    }
  });

  it('pending rows count toward the cap', async () => {
    const s = await seed({ cap: 1 });
    expect((await reserve(env, authFor(s, 1), 'stage', 0.01)).id).toBeDefined(); // left pending
    expect((await reserve(env, authFor(s, 1), 'stage', 0.01)).error.status).toBe(402);
  });

  it('caps shop searches per agency (default and per-agency column)', async () => {
    const s = await seed();
    const saved = env.SHOP_MONTHLY_CAP;
    env.SHOP_MONTHLY_CAP = '2';
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => reserve(env, authFor(s, 200), 'shop', 0.01)),
      );
      expect(results.filter((r) => r.id !== undefined)).toHaveLength(2);
      const refused = results.find((r) => r.error);
      expect(refused.error.status).toBe(402);
      expect((await refused.error.json()).title).toBe('search-limit');
      // stagings are a separate count
      expect((await reserve(env, authFor(s, 200), 'stage', 0.01)).id).toBeDefined();
    } finally {
      env.SHOP_MONTHLY_CAP = saved;
    }
    const t = await seed();
    expect((await reserve(env, authFor(t, 200, 0), 'shop', 0.01)).error.status).toBe(402); // column overrides default
  });
});

describe('account deletion keeps the billing ledger', () => {
  it('anonymises billable and billed-failure rows and deletes only failed rows that cost nothing', async () => {
    const s = await seed();
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO usage (agency_id, user_id, kind, status, cost_usd, style, room, created_at) VALUES (?, ?, 'stage', 'error', 0, 'coastal', 'bedroom', ?)",
    )
      .bind(s.agencyId, s.userId, now)
      .run();
    for (const status of ['pending', 'ok', 'unknown', 'error']) {
      await env.DB.prepare(
        "INSERT INTO usage (agency_id, user_id, kind, status, cost_usd, style, room, created_at) VALUES (?, ?, 'stage', ?, 0.05, 'coastal', 'bedroom', ?)",
      )
        .bind(s.agencyId, s.userId, status, now)
        .run();
    }
    const res = await deleteAccount(env, authFor(s, 200), { confirm: true });
    expect(res.status).toBe(200);
    const rows = await env.DB.prepare(
      'SELECT status, user_id, style, room, cost_usd FROM usage WHERE agency_id = ? ORDER BY status',
    )
      .bind(s.agencyId)
      .all();
    expect(rows.results).toEqual([
      { status: 'error', user_id: null, style: null, room: null, cost_usd: 0.05 },
      { status: 'ok', user_id: null, style: null, room: null, cost_usd: 0.05 },
      { status: 'pending', user_id: null, style: null, room: null, cost_usd: 0.05 },
      { status: 'unknown', user_id: null, style: null, room: null, cost_usd: 0.05 },
    ]);
  });
});

describe('image search units', () => {
  it('caps vision crops by units, atomically, and counts their cost in the daily caps', async () => {
    const s = await seed();
    const auth = authFor(s, 200);
    const e = { ...env, VISION_MONTHLY_UNITS: '10' };
    const results = await Promise.all(
      Array.from({ length: 6 }, () => reserve(e, auth, 'vision', 0.0105, {}, 3)),
    );
    expect(results.filter((r) => r.id !== undefined)).toHaveLength(3); // 3 x 3 = 9 <= 10
    const over = results.find((r) => r.error);
    expect(over.error.status).toBe(402);
    expect((await over.error.json()).title).toBe('image-search-limit');
    const units = await env.DB.prepare(
      "SELECT SUM(units) AS u FROM usage WHERE agency_id = ? AND kind = 'vision'",
    )
      .bind(s.agencyId)
      .first('u');
    expect(units).toBe(9);
    expect((await reserve(e, auth, 'vision', 0.0035, {}, 1)).id).toBeDefined(); // exactly 10
    // vision units don't use up shop searches
    expect((await reserve(e, authFor(s, 200, 1), 'shop', 0.03)).id).toBeDefined();
  });
});
