// 盤查總表：依院所習慣格式分頁的 Excel 匯出，逐頁覆核（同意／退回、覆核碼、資料變動後失效）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'ems-ghgsum-'));
process.env.PLATFORM_DB = join(tmp, 'platform.sqlite');
process.env.AUDIT_DATA_DIR = join(tmp, 'data');
process.env.AUDIT_UPLOADS_DIR = join(tmp, 'uploads');
process.env.REPO_DIR = join(tmp, 'repo');
process.env.ACCOUNTS_FILE = join(tmp, 'accounts.json');
process.env.PLATFORM_SCHEDULER = '0';
process.env.JWT_SECRET = 'test-secret-0123456789';
mkdirSync(join(tmp, 'repo', 'src', 'content', 'hospitals'), { recursive: true });
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', '802.json'), JSON.stringify({ name: '國軍高雄總醫院' }));

const db = await import('../src/platform/db.js');
const { runSeeds } = await import('../src/platform/seed.js');
const users = await import('../src/platform/users.js');
const authz = await import('../src/platform/authz.js');
const A = await import('../src/platform/assets.js');
const O = await import('../src/platform/observations.js');
const S = await import('../src/platform/ghg-summary.js');
const { readWorkbook } = await import('../src/xlsx.js');

db.openDb(); runSeeds();
const q = db.q;
const org = authz.orgByHid('802').id;
const a1 = users.bootstrapSysadmin({ username: 'admin1', displayName: '管理員甲', password: 'Admin12345x' });
const ctxOf = (id) => { q.run('UPDATE users SET must_change = 0 WHERE id = ?', id); return authz.contextFor({ uid: id }); };
const sa1 = ctxOf(a1);
const mk = (u, roles) => ctxOf(users.createUser(sa1, { username: u, displayName: u, password: 'Passw0rd123', grants: roles.map((role) => ({ role, scopeType: 'org', scopeId: org })) }).id);
const col = mk('col', ['collector']); const fire = mk('fire', ['custodian']); const viewer = mk('mgr', ['manager']);
const item = (code) => q.get('SELECT id FROM inventory_items WHERE code = ?', code).id;

const gas = A.createAsset(col, { orgId: org, itemId: item('OIL-VEH'), assetType: 'vehicle', name: '公務車 AMW-0936（汽油）', attrs: { fuel: 'gasoline' } }).id;
const dsl = A.createAsset(col, { orgId: org, itemId: item('OIL-VEH'), assetType: 'vehicle', name: '公務車 BDX-0962（柴油）', attrs: { fuel: 'diesel' } }).id;
const carAc = A.createAsset(col, { orgId: org, itemId: item('GAS-REF'), assetType: 'split_ac', name: '公務車空調 HFC-134a（新購設備）', attrs: { refrigerant: 'HFC-134a' } }).id;
const ac = A.createAsset(col, { orgId: org, itemId: item('GAS-REF'), assetType: 'split_ac', name: '空調設備（冷氣、冰水主機） R-410A', attrs: { refrigerant: 'R-410A',
  devices: { year: 2025, from: '清冊.xlsx', rows: [{ 項次: '1', 設備: '分離式冷氣', 冷媒: 'R-410A', '初始量(kg)': 2.4 }] } } }).id;
for (const [m, v] of [['01', 30], ['02', 25.5], ['03', 40]]) O.addObservation(col, { assetId: gas, metricCode: 'oil_consumption_l', periodStart: `2025-${m}-05`, periodEnd: `2025-${m}-06`, rawValue: v });
O.addObservation(col, { assetId: dsl, metricCode: 'oil_consumption_l', periodStart: '2025-01-01', periodEnd: '2026-01-01', rawValue: 1200 });

test('依 802 習慣格式分頁：汽油、柴油、公務車空調、空調設備各一頁；總表逐月加總', () => {
  const st = S.summaryStatus(col, org, 2025);
  const names = st.sheets.map((s) => s.name);
  assert.ok(names.indexOf('5. 公務車_汽油') < names.indexOf('6. 公務車_柴油'));
  assert.ok(names.includes('18. 公務車空調') && names.includes('12. 空調設備－冷氣空調、冰水主機'));
  assert.equal(st.sheets.find((s) => s.name === '5. 公務車_汽油').records, 3);
  assert.equal(st.sheets.find((s) => s.name === '12. 空調設備－冷氣空調、冰水主機').rosterRows, 1);
  assert.ok(st.canReview);

  const { buffer, filename } = S.summaryWorkbook(col, org, 2025);
  assert.match(filename, /114年盤查總表/);
  const wb = readWorkbook(buffer);
  const names2 = [...wb.sheets.keys()];
  assert.equal(names2[0], '總表'); assert.equal(names2.at(-1), '覆核紀錄');
  const text = JSON.stringify([...wb.sheets.get('總表').cells.values()]);
  assert.ok(text.includes('公務車 AMW-0936（汽油）'));
  assert.ok(text.includes('95.5'), '汽油全年合計 30+25.5+40');
  assert.ok(text.includes('1200'), '柴油年度值落在跨月欄與全年');
  const ref = JSON.stringify([...wb.sheets.get(names2.find((n) => n.startsWith('12.'))).cells.values()]);
  assert.ok(ref.includes('分離式冷氣') && ref.includes('設備清冊'));
  assert.match(wb.files.get('xl/workbook.xml').toString(), /_xlnm.Print_Titles/);
});

test('覆核：同意記錄覆核碼；資料變動後變成需重新覆核；退回要寫理由；沒權限擋下', () => {
  const s0 = S.summaryStatus(fire, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(s0.review, null);
  S.reviewSheet(fire, org, { year: 2025, sheet: '5. 公務車_汽油', decision: 'approve', code: s0.code });
  let s1 = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(s1.review.decision, 'approve'); assert.equal(s1.review.stale, false);

  // 覆核碼對不上（畫面載入後資料變了）→ 擋
  assert.throws(() => S.reviewSheet(fire, org, { year: 2025, sheet: '6. 公務車_柴油', decision: 'approve', code: 'XXXXXXXX' }), /變動/);

  O.addObservation(col, { assetId: gas, metricCode: 'oil_consumption_l', periodStart: '2025-04-05', periodEnd: '2025-04-06', rawValue: 12 });
  s1 = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(s1.review.stale, true);
  assert.match(s1.reviewText, /需重新覆核/);

  assert.throws(() => S.reviewSheet(fire, org, { year: 2025, sheet: '6. 公務車_柴油', decision: 'return' }), /哪裡不對/);
  S.reviewSheet(fire, org, { year: 2025, sheet: '6. 公務車_柴油', decision: 'return', note: '少一張加油單' });
  assert.equal(S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '6. 公務車_柴油').review.decision, 'return');

  assert.throws(() => S.reviewSheet(viewer, org, { year: 2025, sheet: '*', decision: 'approve' }), /forbidden|權限/);
  assert.equal(S.summaryStatus(viewer, org, 2025).canReview, false);

  // 全部同意：只處理還沒同意的頁
  const st = S.summaryStatus(col, org, 2025);
  const pending = st.sheets.filter((s) => (s.records || s.rosterRows) && !(s.review && !s.review.stale && s.review.decision === 'approve'));
  const r = S.reviewSheet(col, org, { year: 2025, sheet: '*', decision: 'approve', codes: Object.fromEntries(pending.map((s) => [s.name, s.code])) });
  assert.equal(r.sheets.length, pending.length);
  assert.ok(S.summaryStatus(col, org, 2025).sheets.filter((s) => s.records || s.rosterRows).every((s) => s.review.decision === 'approve' && !s.review.stale));
  assert.throws(() => S.reviewSheet(col, org, { year: 2025, sheet: '*', decision: 'approve' }), /沒有待覆核/);
  assert.ok(q.get("SELECT COUNT(*) n FROM audit_events WHERE action = 'summary.approve'").n >= 2);
});
