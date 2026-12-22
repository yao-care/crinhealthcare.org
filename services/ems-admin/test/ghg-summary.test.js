// 盤查總表：依院所習慣格式分頁的 Excel 匯出；承辦邀請長官逐頁確認（只有被邀請的人能同意／退回、覆核碼、資料變動後失效）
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
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', '804.json'), JSON.stringify({ name: '國軍桃園總醫院' }));
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', '803.json'), JSON.stringify({ name: '國軍臺中總醫院' }));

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
const col = mk('col', ['collector']); const boss = mk('boss', ['manager']); const boss2 = mk('boss2', ['reviewer']); const staff = mk('staff', ['staff']);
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
  assert.ok(st.canInvite);

  const { buffer, filename } = S.summaryWorkbook(col, org, 2025);
  assert.match(filename, /114年盤查總表/);
  const wb = readWorkbook(buffer);
  const names2 = [...wb.sheets.keys()];
  assert.equal(names2[0], '總表'); assert.equal(names2.at(-1), '確認紀錄');
  const text = JSON.stringify([...wb.sheets.get('總表').cells.values()]);
  assert.ok(text.includes('公務車 AMW-0936（汽油）'));
  assert.ok(text.includes('95.5'), '汽油全年合計 30+25.5+40');
  assert.ok(text.includes('1200'), '柴油年度值落在跨月欄與全年');
  const ref = JSON.stringify([...wb.sheets.get(names2.find((n) => n.startsWith('12.'))).cells.values()]);
  assert.ok(ref.includes('分離式冷氣') && ref.includes('設備清冊'));
  assert.match(wb.files.get('xl/workbook.xml').toString(), /_xlnm.Print_Titles/);
});

test('承辦邀請長官確認：只有被邀請的人能同意／退回；資料變動後需重新確認；長官只下載自己那幾頁', () => {
  const ids = S.reviewerCandidates(col, org).map((u) => u.id);
  assert.ok(ids.includes(boss.userId) && ids.includes(boss2.userId));
  assert.ok(!ids.includes(col.userId), '不能邀請自己');
  assert.ok(!ids.includes(staff.userId), '看不到盤點資料的帳號不能邀請');
  assert.throws(() => S.inviteReview(boss, org, { year: 2025, sheets: ['5. 公務車_汽油'], reviewerIds: [boss2.userId] }), /forbidden/);
  assert.throws(() => S.inviteReview(col, org, { year: 2025, sheets: ['5. 公務車_汽油'], reviewerIds: [staff.userId] }), /本院/);

  const r = S.inviteReview(col, org, { year: 2025, sheets: ['5. 公務車_汽油', '6. 公務車_柴油'], reviewerIds: [boss.userId], note: '請 12/31 前確認' });
  assert.equal(r.invited, 2);
  assert.equal(S.inviteReview(col, org, { year: 2025, sheets: ['5. 公務車_汽油'], reviewerIds: [boss.userId] }).invited, 0, '重複邀請不再建');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'summary.invite'", boss.userId));
  let st = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(st.invites[0].reviewerName, 'boss'); assert.match(st.reviewText, /待 boss 確認/);

  const mine = S.myInvites(boss);
  assert.equal(mine.filter((x) => x.status === 'pending').length, 2);
  const gasInv = mine.find((x) => x.sheet === '5. 公務車_汽油');
  // 別人不能替長官按
  assert.throws(() => S.reviewInvites(col, { ids: [gasInv.id], decision: 'approve' }), /被邀請的人/);
  assert.throws(() => S.reviewInvites(boss, { ids: [gasInv.id], decision: 'approve', codes: { [gasInv.id]: 'XXXXXXXX' } }), /變動/);
  S.reviewInvites(boss, { ids: [gasInv.id], decision: 'approve', codes: { [gasInv.id]: gasInv.code } });
  st = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(st.review.decision, 'approve'); assert.equal(st.review.by, 'boss'); assert.equal(st.invites.length, 0);
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'summary.approved'", col.userId), '通知邀請的承辦');
  assert.throws(() => S.reviewInvites(boss, { ids: [gasInv.id], decision: 'approve' }), /處理過/);

  // 資料變動 → 需重新確認
  O.addObservation(col, { assetId: gas, metricCode: 'oil_consumption_l', periodStart: '2025-04-05', periodEnd: '2025-04-06', rawValue: 12 });
  st = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '5. 公務車_汽油');
  assert.equal(st.review.stale, true); assert.match(st.reviewText, /需重新確認/);

  // 退回要寫理由
  const dslInv = S.myInvites(boss).find((x) => x.sheet === '6. 公務車_柴油' && x.status === 'pending');
  assert.throws(() => S.reviewInvites(boss, { ids: [dslInv.id], decision: 'return' }), /哪裡不對/);
  S.reviewInvites(boss, { ids: [dslInv.id], decision: 'return', note: '少一張加油單' });
  assert.equal(S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '6. 公務車_柴油').review.decision, 'return');
  assert.ok(q.get("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'summary.returned'", col.userId));

  // 取消邀請
  S.inviteReview(col, org, { year: 2025, sheets: ['6. 公務車_柴油'], reviewerIds: [boss2.userId] });
  const inv2 = S.summaryStatus(col, org, 2025).sheets.find((s) => s.name === '6. 公務車_柴油').invites[0];
  S.cancelInvite(col, inv2.id);
  assert.equal(S.myInvites(boss2).length, 0);

  // 長官只下載自己那幾頁
  const { buffer } = S.summaryWorkbook(boss, org, 2025, { sheets: ['5. 公務車_汽油'] });
  const names = [...readWorkbook(buffer).sheets.keys()];
  assert.deepEqual(names, ['總表', '5. 公務車_汽油', '確認紀錄']);
  assert.ok(q.get("SELECT COUNT(*) n FROM audit_events WHERE action IN ('summary.approve','summary.return','summary.invite')").n >= 3);
});

// ── 院方原檔格式 ──
const { insertRowsAfter, originalOf } = await import('../src/platform/original-export.js');
const { buildWorkbook, mergeWorkbooks, patchWorkbook } = await import('../src/xlsx.js');
const E = await import('../src/platform/evidence.js');

test('原檔格式：原檔工作表原封不動，只改寫平台改過的格子；公式格不覆寫；最後加平台對照與確認紀錄', async () => {
  const name = '5. 公務車_汽油';
  const orig = buildWorkbook([{ name: '溫室氣體排放', rows: [['合計', { f: `'${name}'!K2` }]] },
    { name, rows: [[{ v: '發票編號', s: 'head' }, '院區', '車牌號碼', '購買日期', '燃料種類', '燃料使用量', '', '', '', '', '總用油量'], ['A1', '802', 'AMW-0936', '2024-01-05', '車用汽油', { v: 30, s: 'num' }, '', '', '', '', { f: 'SUM(F2:F9)' }]] }]).buffer;
  await E.storeEvidence(col, { orgId: org, filename: '國軍高雄總醫院2024年溫室氣體盤查工作簿.xlsx', data: orig, kind: '溫室氣體盤查表單' });
  const add = (v) => O.addObservation(col, { assetId: gas, metricCode: 'oil_consumption_l', periodStart: '2024-01-05', periodEnd: '2024-01-06', rawValue: v, sourceRecordKey: `wb802-2024:${name}!2:oil_consumption_l` });
  add(30);
  assert.equal(originalOf(col, { id: org, code: '802' }, 2024).mode, 'keyed');
  let r = await S.originalSummary(col, org, 2024);
  let wb = readWorkbook(r.buffer);
  assert.deepEqual([...wb.sheets.keys()], ['溫室氣體排放', name, '平台對照', '確認紀錄']);
  assert.equal(r.changes.length, 0); assert.equal(wb.sheets.get(name).cells.get('F2'), '30');

  add(42);
  r = await S.originalSummary(col, org, 2024); wb = readWorkbook(r.buffer);
  assert.equal(wb.sheets.get(name).cells.get('F2'), '42');
  assert.ok(wb.sheets.get(name).formulas.has('K2') && wb.sheets.get('溫室氣體排放').formulas.has('B1'));
  assert.deepEqual(r.changes.map((c) => [c.sheet, c.ref, c.from, c.to]), [[name, 'F2', '30', 42]]);

  // 長官只看被邀請的頁：其他頁隱藏但保留（公式不斷）
  r = await S.originalSummary(col, org, 2024, { sheets: [name] }); wb = readWorkbook(r.buffer);
  const xml = wb.files.get('xl/workbook.xml').toString();
  assert.match(xml, /name="溫室氣體排放"[^>]*state="hidden"/); assert.doesNotMatch(xml, new RegExp(`name="${name}"[^>]*state="hidden"`));

  // 平台另外登錄、原檔沒有的列：不硬塞，列在對照頁
  O.addObservation(col, { assetId: gas, metricCode: 'oil_consumption_l', periodStart: '2024-02-05', periodEnd: '2024-02-06', rawValue: 11 });
  r = await S.originalSummary(col, org, 2024);
  assert.equal(r.notes.length, 1); assert.match(r.notes[0].text, /11 L/);
  // 沒有原檔的年度回平台統一格式
  assert.equal([...readWorkbook((await S.originalSummary(col, org, 2025)).buffer).sheets.keys()][0], '總表');
});

test('插列：合計範圍延伸、下方公式與儲存格下移；連續合併三本不互相覆蓋', () => {
  const src = buildWorkbook([{ name: '冷媒', rows: [['項次', '量'], [1, 10], [2, 20], ['合計', { f: 'SUM(B2:B3)' }], ['查表', { f: '$B$4*2' }]], merges: ['A5:A6'] }]).buffer;
  const s = readWorkbook(insertRowsAfter(src, '冷媒', 3, 2));
  const x = s.files.get(s.sheets.get('冷媒').path).toString();
  assert.match(x, /<c r="B6"[^>]*><f>SUM\(B2:B5\)<\/f>/); assert.match(x, /<c r="B7"[^>]*><f>\$B\$6\*2<\/f>/); assert.match(x, /mergeCell ref="A7:A8"/);
  assert.equal(s.sheets.get('冷媒').cells.get('A4'), undefined);
  const one = (n, v) => buildWorkbook([{ name: n, rows: [[v]] }]).buffer;
  const m = readWorkbook(mergeWorkbooks(mergeWorkbooks(one('甲', 'a'), one('乙', 'b')), one('丙', 'c'))).sheets;
  assert.deepEqual([...m].map(([n, sh]) => [n, sh.cells.get('A1')]), [['甲', 'a'], ['乙', 'b'], ['丙', 'c']]);
  const p = readWorkbook(patchWorkbook(src, new Map([['冷媒', new Map([['B9', { v: 5, like: 'B2' }]])]])).buffer);
  assert.equal(p.sheets.get('冷媒').cells.get('B9'), '5');
});

test('804 盤查清冊：全部頁籤都列出；逐筆改值時排放量表的活動數據跟著重加；篩選藏起來的列要顯示', async () => {
  const { buildWorkbook, unzip, zip } = await import('../src/xlsx.js');
  const E = await import('../src/platform/evidence.js');
  const org4 = authz.orgByHid('804').id;
  const c4 = ctxOf(users.createUser(sa1, { username: 'c804', displayName: 'c804', password: 'Passw0rd123', grants: [{ role: 'collector', scopeType: 'org', scopeId: org4 }] }).id);
  const L = '3. 逐筆溫室氣體排放量'; const T = '4. 溫室氣體排放量'; const head = [['據點', '活動項目', '排放源'], ['']];
  const row = (d, v) => ['本院', 'A01. 廚房、鍋爐', 'NG1天然氣', d, '', '', '', '', v];
  let { buffer } = buildWorkbook([{ name: '目錄', rows: [['盤查清冊目錄']] }, { name: L, rows: [...head, row('1月', 100), row('2月', 50)] },
    { name: T, rows: [...head, ['本院', 'A01. 廚房、鍋爐', 'NG1天然氣', '', '', '', '', 150]] }]);
  const F = unzip(buffer); const k = readWorkbook(buffer).sheets.get(L).path;
  F.set(k, Buffer.from(F.get(k).toString('utf8').replace(/<row\b([^>]*r="4"[^>]*)>/, '<row$1 hidden="1">')
    .replace('</sheetData>', '</sheetData><autoFilter ref="A2:I4"><filterColumn colId="3"><filters><filter val="1月"/></filters></filterColumn></autoFilter>')));
  buffer = zip(F);
  await E.storeEvidence(c4, { orgId: org4, filename: '2025國軍桃園總醫院溫室氣體盤查清冊_v3.xlsx', data: buffer }, { skipCheck: true });
  const ng = A.createAsset(c4, { orgId: org4, itemId: item('GAS-NG'), assetType: 'gas_account', name: '天然氣', attrs: { fuel: 'ng' } }).id;
  const add = (r, m, v) => O.addObservation(c4, { assetId: ng, metricCode: 'ng_consumption_m3', periodStart: `2025-0${m}-01`, periodEnd: `2025-0${m + 1}-01`, rawValue: v, sourceRecordKey: `wb804-2025:${L}!${r}:ng_consumption_m3` }, { method: 'import', skipCheck: true });
  add(3, 1, 100); add(4, 2, 50); add(4, 2, 80);
  const names = S.summaryStatus(c4, org4, 2025).sheets.map((s) => `${s.name}|${s.kind}`);
  assert.ok(names.includes('目錄|info') && names.includes(`${T}|derived`) && names.includes(`${L}|data`));
  const r = await S.originalSummary(c4, org4, 2025); const wb = readWorkbook(r.buffer);
  assert.equal(Number(wb.sheets.get(L).cells.get('I4')), 80);
  assert.equal(Number(wb.sheets.get(T).cells.get('H3')), 180);
  const x = wb.files.get(wb.sheets.get(L).path).toString();
  assert.ok(!x.includes('hidden="1"') && !x.includes('filterColumn') && x.includes('<autoFilter ref="A2:I4"'));
});

test('803 盤查表：後來只交回填報頁時仍用頁籤最齊的版本；清冊新增的冷媒設備接在清單後，化糞池逐單位寫回', async () => {
  const { buildWorkbook } = await import('../src/xlsx.js');
  const E = await import('../src/platform/evidence.js');
  const org3 = authz.orgByHid('803').id;
  const c3 = ctxOf(users.createUser(sa1, { username: 'c803', displayName: 'c803', password: 'Passw0rd123', grants: [{ role: 'collector', scopeType: 'org', scopeId: org3 }] }).id);
  const R = '類別1(逸散-冷煤)'; const T = '類別1(逸散-化糞池調查表)'; const at = (o) => { const a = Array(31).fill(''); for (const [i, v] of Object.entries(o)) a[i] = v; return a; };
  const ref = [[''], [''], ['冷煤型號'], at({ 9: '天基', 10: 'WS2-150HE1SSW', 11: 'R-134a', 12: 150, 13: 1, 19: 150, 20: 1, 26: { f: 'S4+T4*U4' }, 30: 'R-134a' }), at({ 26: { f: 'S5+T5*U5' } }), at({ 26: { f: 'S6+T6*U6' } })];
  const line = (r, unit, memo, days, k) => at({ 1: unit, 2: memo, 4: days, 6: 2, 10: k, 14: { f: `(G${r}*K${r})*E${r}` } });
  const septic = [[''], [''], at({ 1: '據點名稱' }), [''], line(5, 'OK便利商店', '', 365, 9), line(6, '咖啡', '例假日', 52, 4), at({ 1: '志工', 14: 100 })];
  const full = buildWorkbook([{ name: R, rows: ref }, { name: T, rows: septic }, { name: '盤查清冊', rows: [['彙整']] }]).buffer;
  const part = buildWorkbook([{ name: R, rows: ref }]).buffer;
  await E.storeEvidence(c3, { orgId: org3, filename: '2026溫室氣體盤查表-國軍臺中總醫院-1151219.xlsx', data: full }, { skipCheck: true });
  await E.storeEvidence(c3, { orgId: org3, filename: '2026溫室氣體盤查表-國軍臺中總醫院-1151222.xlsx', data: part }, { skipCheck: true });
  q.run("UPDATE evidence_files SET uploaded_at = '2099-01-01T00:00:00Z' WHERE org_id = ? AND filename LIKE '%1151222%'", org3);
  assert.match(originalOf(c3, { id: org3, code: '803' }, 2026).files[0].filename, /1151219/);
  const dev = (型號, 冷媒, kg, 數量) => ({ 項次: '1', 位置: '餐廳', 設備: '冰箱', 型號, 冷媒, '初始量(kg)': kg, 數量 });
  A.createAsset(c3, { orgId: org3, itemId: item('GAS-REF'), assetType: 'refrigerator', name: '冷媒設備', attrs: { devices: { year: 2026, rows: [dev('天基 WS2-150-HE1SSW 製造號碼1', 'R-134a', 150, 1), dev('奇享 CS-4001', 'R-404A', 1.3, 1)] } } });
  A.createAsset(c3, { orgId: org3, itemId: item('ACT-STAFF'), assetType: 'org_activity', name: '員工人數與工時', attrs: { workHours: { year: 2026, rows: [{ 單位: '全家', 備註: '', 天數: 365, 早班: 2, 早班時數: 8, 人時: 5840 }, { 單位: '志工', 備註: '', 人時: 120 }] } } });
  const r = await S.originalSummary(c3, org3, 2026); const wb = readWorkbook(r.buffer).sheets; const g = (s, c) => wb.get(s).cells.get(c);
  assert.ok(wb.has('盤查清冊'));
  assert.deepEqual(['J5', 'K5', 'L5', 'T5', 'U5'].map((c) => g(R, c)), ['奇享', 'CS-4001', 'R-404A', '1.3', '1']); assert.equal(g(R, 'K6'), undefined);
  assert.ok(wb.get(R).formulas.has('AA5')); assert.ok(r.notes.some((x) => /R-404A 1\.3 kg/.test(x.text)));
  assert.deepEqual([g(T, 'B5'), g(T, 'K5'), g(T, 'E6'), g(T, 'O7')], ['全家', '8', '0', '120']);
});
