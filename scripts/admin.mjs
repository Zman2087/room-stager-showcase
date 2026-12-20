#!/usr/bin/env node
// Room Stager admin: issue access codes and manage agencies. Writes SQL for `wrangler d1 execute`;
// it never talks to Cloudflare itself. HASH_SECRET must match the Worker's secret.
//
//   HASH_SECRET=... node scripts/admin.mjs agency --name "Example Realty" --cap 200      > out.sql
//   HASH_SECRET=... node scripts/admin.mjs user --agency 1 --email agent@example.com  > out.sql   (prints the code to stderr once)
//   HASH_SECRET=... node scripts/admin.mjs rotate --email agent@example.com           > out.sql
//   node scripts/admin.mjs suspend --email agent@example.com                          > out.sql
//   npx wrangler d1 execute room-stager --remote --file out.sql     (then delete out.sql)
import { createHash, randomInt } from 'node:crypto';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => {
  const i = rest.indexOf(`--${k}`);
  return i > -1 ? rest[i + 1] : undefined;
};
const die = (m) => {
  console.error(m);
  process.exit(2);
};
const sql = (s) => `'${String(s).replace(/'/g, "''")}'`;
const now = Date.now();

// Crockford-style alphabet without 0/O/1/I/L: 31 symbols, 20 of them ≈ 99 bits.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function newCode() {
  let s = '';
  for (let i = 0; i < 20; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s.match(/.{5}/g).join('-');
}
function hashCode(code) {
  const secret = process.env.HASH_SECRET;
  if (!secret || secret.length < 32)
    die('Set HASH_SECRET (32+ chars, the same value as the Worker secret).');
  const norm = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return createHash('sha256').update(`code:${secret}:${norm}`).digest('hex');
}
function email() {
  const e = String(opt('email') || '')
    .trim()
    .toLowerCase();
  if (!/^[^\s@'"]+@[^\s@'"]+\.[a-z]{2,}$/.test(e)) die('Give a valid --email.');
  return e;
}

if (cmd === 'agency') {
  const name = String(opt('name') || '').trim();
  const cap = Number(opt('cap') || 200);
  if (!name || name.length > 120) die('Give --name (up to 120 characters).');
  if (!Number.isInteger(cap) || cap < 0) die('--cap must be a whole number.');
  console.log(
    `INSERT INTO agencies (name, monthly_image_cap, created_at) VALUES (${sql(name)}, ${cap}, ${now});`,
  );
  console.log('SELECT id, name FROM agencies ORDER BY id DESC LIMIT 1;');
} else if (cmd === 'user') {
  const agency = Number(opt('agency'));
  if (!Number.isInteger(agency) || agency < 1) die('Give --agency <id>.');
  const code = newCode();
  console.log(
    `INSERT INTO users (agency_id, email, code_hash, created_at) VALUES (${agency}, ${sql(email())}, ${sql(hashCode(code))}, ${now});`,
  );
  console.error(`Access code (shown once, send it privately): ${code}`);
} else if (cmd === 'rotate') {
  const code = newCode();
  const e = email();
  console.log(`UPDATE users SET code_hash = ${sql(hashCode(code))} WHERE email = ${sql(e)};`);
  console.log(
    `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${sql(e)});`,
  );
  console.error(`New access code (shown once): ${code}`);
} else if (cmd === 'suspend') {
  const e = email();
  console.log(`UPDATE users SET status = 'suspended' WHERE email = ${sql(e)};`);
  console.log(
    `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${sql(e)});`,
  );
} else {
  die('Commands: agency | user | rotate | suspend (see the top of this file).');
}
