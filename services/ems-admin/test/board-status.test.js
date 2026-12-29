// 狀態看板的兩支唯讀端點：數字、鑰匙、備份回報
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'ems-board-'));
const KEY = 'fake-key-for-test';
const keyFile = join(tmp, 'key');
Object.assign(process.env, {
  PLATFORM_DB: join(tmp, 'p.sqlite'), AUDIT_DATA_DIR: join(tmp, 'data'), AUDIT_UPLOADS_DIR: join(tmp, 'up'), REPO_DIR: join(tmp, 'repo'),
  ACCOUNTS_FILE: join(tmp, 'accounts.json'), PLATFORM_SCHEDULER: '0', JWT_SECRET: 'board-test-secret-123456', COOKIE_SECURE: '0',
  HTTP_PORT: String(20000 + Math.floor(Math.random() * 2000)), IZUNA_KEY_FILE: keyFile,
});
mkdirSync(join(tmp, 'repo', 'src', 'content', 'hospitals'), { recursive: true });
writeFileSync(process.env.ACCOUNTS_FILE, JSON.stringify({ accounts: [] }));

const db = await import('../src/platform/db.js');
const { filingStatus, healthStatus } = await import('../src/board-status.js');
db.openDb();
const base = `http://127.0.0.1:${process.env.HTTP_PORT}`;
const NOW = Date.parse('2026-12-29T04:00:00Z'); // 台北 12:00
const t = db.nowIso();

for (const code of ['h1', 'h2', 'demo']) db.insert('organizations', { id: `org_${code}`, kind: 'hospital', code, name: `秘密院所${code}`, created_at: t, updated_at: t });
for (const u of ['staff', 'boss', 'demo-collector']) db.insert('users', { id: `u_${u}`, username: u, password: 'x', display_name: `秘密姓名${u}`, created_at: t, updated_at: t });
db.insert('grants', { id: 'g1', user_id: 'u_boss', role: 'sysadmin', scope_type: 'global', granted_by: 'test', created_at: t });

// 稽核表不可改刪，所以直接帶指定時間寫入
let n = 0;
const ev = (at, action = 'observation.create', actor = 'u_staff', org = 'org_h1', after = null) =>
  db.insert('audit_events', { at, actor, org_id: org, action, after, prev_hash: 'x', hash: `h${n++}` });

before(async () => {
  const mod = await import('../src/server.js');
  mod.start(); await new Promise((r) => setTimeout(r, 200));
});
after(async () => { await (await import('../src/server.js')).stop(); rmSync(tmp, { recursive: true, force: true }); });

test('平台未滿 56 天：不給 previous；同院同日只算一次、今天不算', () => {
  ev('2026-12-28T16:00:00.000Z'); // 台北 12/29：今天
  ev('2026-12-28T15:59:59.000Z'); ev('2026-12-28T10:00:00.000Z'); // 同院同日
  ev('2026-12-28T10:00:00.000Z', 'asset.update', 'u_staff', 'org_h2');
  ev('2026-11-30T16:00:00.000Z', 'evidence.upload'); // 台北 12/01：本期第一天
  ev('2026-11-30T15:59:59.000Z'); // 台北 11/30：前期
  const s = filingStatus(NOW);
  assert.equal(s.value, 3);
  assert.equal('previous' in s, false);
  assert.equal(s.days.length, 56);
  assert.deepEqual(s.days[0], ['2026-11-03', 0]);
  assert.deepEqual(s.days[27], ['2026-11-30', 1]);
  assert.deepEqual(s.days[28], ['2026-12-01', 1]);
  assert.deepEqual(s.days[55], ['2026-12-28', 2]);
  assert.equal(s.updated, '2026-12-29T12:00:00+08:00');
  assert.ok(s.label.length <= 6);
});

test('排程、系統管理員、示範院所、示範帳號、登入與下載都不算', () => {
  const at = '2026-12-10T02:00:00.000Z';
  ev(at, 'observation.create', 'scheduler'); ev(at, 'observation.create', 'u_boss');
  ev(at, 'observation.create', 'u_staff', 'org_demo'); ev(at, 'observation.create', 'u_demo-collector');
  ev(at, 'auth.login'); ev(at, 'evidence.download'); ev(at, 'summary.export');
  assert.equal(filingStatus(NOW).value, 3);
});

test('有完整前期資料時才給 previous', () => {
  ev('2026-11-02T15:59:59.000Z'); // 台北 11/02：早於前期，只證明資料夠久
  const s = filingStatus(NOW);
  assert.equal(s.value, 3); assert.equal(s.previous, 1);
});

test('備份回報：沒備份、成功、最近一次失敗、漏跑', () => {
  const job = (now = NOW) => healthStatus(now).jobs[0];
  assert.deepEqual(job(), { name: '平台資料庫備份', ok: false });
  ev('2026-12-27T18:00:00.000Z', 'backup.create', 'scheduler', null, { ok: true });
  assert.deepEqual(job(), { name: '平台資料庫備份', ok: true, last_ok: '2026-12-28T02:00:00+08:00' });
  assert.equal(job(NOW + 2 * 86_400_000).ok, false);
  ev('2026-12-28T18:00:00.000Z', 'backup.create', 'scheduler', null, { ok: false });
  assert.deepEqual(job(), { name: '平台資料庫備份', ok: false, last_ok: '2026-12-28T02:00:00+08:00' });
});

test('HTTP：鑰匙不對 401、讀不到 503、對了才給且不含個資；health.json 公開', async () => {
  const get = (path, auth) => fetch(base + path, auth ? { headers: { authorization: auth } } : {});
  assert.equal((await get('/status.json', `Bearer ${KEY}`)).status, 503);
  writeFileSync(keyFile, '\n');
  assert.equal((await get('/status.json', 'Bearer ')).status, 503);
  writeFileSync(keyFile, `${KEY}\n`);
  assert.equal((await get('/status.json')).status, 401);
  assert.equal((await get('/status.json', 'Bearer wrong')).status, 401);
  const r = await get('/status.json', `Bearer ${KEY}`);
  assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
  const text = await r.text();
  assert.ok(Object.keys(JSON.parse(text)).every((k) => ['label', 'value', 'previous', 'days', 'updated'].includes(k)));
  for (const s of ['秘密', 'u_staff', 'org_h1', KEY]) assert.equal(text.includes(s), false);
  const h = await get('/health.json');
  assert.equal(h.status, 200); assert.equal(h.headers.get('cache-control'), 'no-store');
  assert.equal((await h.json()).ok, true);
});
