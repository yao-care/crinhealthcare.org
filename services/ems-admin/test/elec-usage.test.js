// 用電量表匯出（院所 Excel 格式）＋佐證線上預覽：帳單月份歸屬、年度彙總不混進月份、右側附帳單內容
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'ems-elec-'));
process.env.PLATFORM_DB = join(tmp, 'platform.sqlite');
process.env.AUDIT_DATA_DIR = join(tmp, 'data');
process.env.AUDIT_UPLOADS_DIR = join(tmp, 'uploads');
process.env.REPO_DIR = join(tmp, 'repo');
process.env.ACCOUNTS_FILE = join(tmp, 'accounts.json');
process.env.PLATFORM_SCHEDULER = '0';
process.env.JWT_SECRET = 'test-secret-0123456789';
mkdirSync(join(tmp, 'repo', 'src', 'content', 'hospitals'), { recursive: true });
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', 'yuli.json'), JSON.stringify({ name: '臺北榮民總醫院玉里分院' }));
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', 'other.json'), JSON.stringify({ name: '另一家醫院' }));

const db = await import('../src/platform/db.js');
const { runSeeds } = await import('../src/platform/seed.js');
const users = await import('../src/platform/users.js');
const authz = await import('../src/platform/authz.js');
const A = await import('../src/platform/assets.js');
const S = await import('../src/platform/sources.js');
const O = await import('../src/platform/observations.js');
const E = await import('../src/platform/evidence.js');
const EU = await import('../src/platform/elec-usage.js');
const { unzip } = await import('../src/xlsx.js');
db.openDb(); runSeeds();
const q = db.q;
const org = authz.orgByHid('yuli').id;
const a1 = users.bootstrapSysadmin({ username: 'admin1', displayName: '管理員甲', password: 'Admin12345x' });
const ctxOf = (id) => { q.run('UPDATE users SET must_change = 0 WHERE id = ?', id); return authz.contextFor({ uid: id }); };
const sa = ctxOf(a1);
const mk = (u, roles) => ctxOf(users.createUser(sa, { username: u, displayName: u, password: 'Passw0rd123', grants: roles.map((role) => ({ role, scopeType: 'org', scopeId: org })) }).id);
const adm = mk('adm', ['org_admin', 'collector', 'reporter']);
const outsider = ctxOf(users.createUser(sa, { username: 'out', displayName: 'out', password: 'Passw0rd123', grants: [{ role: 'org_admin', scopeType: 'org', scopeId: authz.orgByHid('other').id }] }).id);

// 1×1 PNG
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000301010018dd8db40000000049454e44ae426082', 'hex');
const hasPdftoppm = (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
function tinyPdf() {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] >>'];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj ${o} endobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out);
}

const asset = A.createAsset(adm, { orgId: org, domain: 'electricity', assetType: 'power_account', name: '外購電力（合計）' });
const assetId = asset.id || asset;
const src = S.saveSource(adm, { assetId, name: '本院', sourceType: 'bill', location: '臺北市某路 1 號', note: '16-71-1200-11-1' });
S.saveSource(adm, { assetId, name: '門診部', sourceType: 'bill', location: '臺北市某街 2 號', note: '16-73-3530-10-5 等 4 個電號' });
const srcId = src.id || src;

test('帳單依用電期間歸月；年度彙總放「清冊原登錄」，不混進月份', async () => {
  const pdf = await E.storeEvidence(adm, { orgId: org, filename: '114年09月份電費清單.pdf', data: tinyPdf() });
  const img = await E.storeEvidence(adm, { orgId: org, filename: '7月帳單照片.png', data: PNG });
  O.addObservation(adm, { assetId, metricCode: 'elec_purchased_kwh', periodStart: '2025-08-01', periodEnd: '2025-09-01', rawValue: '468700', rawUnit: 'kWh', sourceId: srcId, note: '114年09月份電費清單' }, { evidenceIds: [pdf.id] });
  O.addObservation(adm, { assetId, metricCode: 'elec_purchased_kwh', periodStart: '2025-06-15', periodEnd: '2025-07-15', rawValue: '30000', rawUnit: 'kWh', sourceId: srcId }, { evidenceIds: [img.id] });
  O.addObservation(adm, { assetId, metricCode: 'elec_purchased_kwh', periodStart: '2025-01-01', periodEnd: '2026-01-01', rawValue: '4465875.7', rawUnit: 'kWh' }, { method: 'import' });
  const m = EU.elecUsageModel(adm, { orgId: org, year: 2025 });
  assert.deepEqual(m.cols.map((c) => c.name), ['本院', '門診部']);
  assert.equal(m.months[7].label, '114年8月');
  assert.equal(m.months[7].values[0], 468700);
  assert.match(m.months[7].notes[0], /本院：114年09月份電費清單；佐證 E\d/);
  assert.equal(m.months[8].values[0], null, '9 月沒有帳單就留空，不補數');
  // 跨月帳單依天數分攤（6/15～7/15：6 月 16 天、7 月 14 天）
  assert.equal(Math.round(m.months[5].values[0]), 16000); assert.equal(Math.round(m.months[6].values[0]), 14000);
  assert.match(m.months[5].notes[0], /依天數分攤/);
  assert.equal(m.annualKwh, 4465875.7);
  assert.equal(m.evidence.length, 2);
});

test('匯出的 Excel：合計公式、右側附帳單圖片', async () => {
  const { buffer, filename } = await EU.elecUsageWorkbook(adm, { orgId: org, year: 2025 });
  assert.match(filename, /114年度用電量/);
  const files = unzip(buffer);
  const sheet = files.get('xl/worksheets/sheet1.xml').toString('utf8');
  assert.match(sheet, /<f>SUM\(B\d+:E\d+\)<\/f>/);
  assert.match(sheet, /468700/);
  assert.match(sheet, /【佐證附件】E1/);
  assert.match(sheet, /<drawing r:id="rId1"\/>/);
  const media = [...files.keys()].filter((k) => k.startsWith('xl/media/'));
  assert.equal(media.length, hasPdftoppm ? 2 : 1, 'PDF 轉成圖片、照片原圖都附在右邊');
  assert.match(files.get('[Content_Types].xml').toString('utf8'), /Extension="png"/);
  assert.match(files.get('xl/workbook.xml').toString('utf8'), /fullCalcOnLoad/);
});

test('預覽：有權限才看得到；PDF 逐頁轉圖', async () => {
  const ev = q.get("SELECT id FROM evidence_files WHERE filename = '114年09月份電費清單.pdf'");
  await assert.rejects(() => E.evidencePages(outsider, ev.id), /權限/);
  assert.throws(() => EU.elecUsageModel(outsider, { orgId: org, year: 2025 }));
  if (!hasPdftoppm) return;
  const { pages } = await E.evidencePages(adm, ev.id);
  assert.equal(pages.length, 1);
  const pg = await E.evidencePageImage(adm, ev.id, 1);
  assert.equal(pg.mime, 'image/png'); assert.equal(pg.data.readUInt32BE(0), 0x89504e47);
});

test('活動數據收集表：多頁籤匯入逐月數值與內嵌圖片，重匯不重複，匯出保留所有頁籤並帶回系統值', async () => {
  const { buildWorkbook, readWorkbook } = await import('../src/xlsx.js');
  const CW = await import('../src/platform/collect-workbook.js');
  const months = Array.from({ length: 12 }, (_, i) => [`114年${i + 1}月`, 1000 + i, i === 7 ? null : 10 + i, null, null, null, { f: `SUM(B${8 + i}:F${8 + i})` }, '']);
  const { buffer: buf } = buildWorkbook([
    { name: '填表說明', rows: [['說明']] },
    { name: '用電量', rows: [['某醫院 114年度用電量（依台電電費單）'], ['說明'], [], ['據點', '本院', '門診部', '（其他電號）'], ['地址', 'a', 'b'], ['電號', 'x', 'y'], ['用電期間／月份', '度', '度', '度', '度', '度', '當月合計(度)', '備註'], ...months],
      images: [{ col: 9, row: 0, data: PNG, ext: 'png', w: 10, h: 10, name: 'p1' }] },
    { name: '用水量', rows: [['某醫院 114年度用水量'], [], [], ['據點', '日間病房'], ['水表號', 'W-1'], ['月份', '度', '當月合計(度)', '備註'], ['114年11月', 830, null, '日間病房：114/11/01~11/28'], ['114年12月', 898, null, '日間病房：114/11/29~12/31']] },
  ]);
  const ev = await E.storeEvidence(adm, { orgId: org, filename: '收集表.xlsx', data: buf, kind: CW.WORKBOOK_KIND });
  const r1 = await CW.importCollectWorkbook(adm, { orgId: org, evidenceId: ev.id });
  assert.equal(r1.year, 2025);
  assert.equal(r1.images, 1);
  assert.equal(r1.created + r1.duplicate, 23 + 2, JSON.stringify(r1)); // 前一個測試已登錄的 8 月帳單只補佐證、不重建
  const w = q.get("SELECT period_start, period_end FROM observations WHERE metric_code = 'water_withdrawal_m3' AND raw_value = '830'");
  assert.deepEqual([w.period_start, w.period_end], ['2025-11-01', '2025-11-29']);
  const r2 = await CW.importCollectWorkbook(adm, { orgId: org, evidenceId: ev.id });
  assert.equal(r2.created || 0, 0);
  const n = q.get("SELECT COUNT(*) n FROM observation_evidence oe JOIN observations o ON o.id = oe.observation_id WHERE o.raw_value = '1000' AND oe.evidence_id <> ?", ev.id).n; // 月數值連到原檔以外，也連到該頁籤附圖
  assert.ok(n > 0);
  const out = await CW.exportCollectWorkbook(adm, { orgId: org, evidenceId: ev.id });
  const { sheets } = readWorkbook(out.buffer);
  assert.deepEqual([...sheets.keys()], ['填表說明', '用電量', '用水量']);
  assert.equal(sheets.get('用電量').cells.get('B8'), '1000');
  assert.ok(sheets.get('用電量').formulas.has('G8'));
  assert.ok([...unzip(out.buffer).keys()].some((k) => k.startsWith('xl/media/')));
  assert.match(unzip(out.buffer).get('xl/workbook.xml').toString(), /fullCalcOnLoad="1"/);
  await assert.rejects(() => CW.importCollectWorkbook(outsider, { orgId: org, evidenceId: ev.id }));
});

test('收集表拆成 A、B 檔：合併成一本，頁籤、字串、樣式不錯位', async () => {
  const { buildWorkbook, mergeWorkbooks, readWorkbook } = await import('../src/xlsx.js');
  const a = buildWorkbook([{ name: '填表說明', rows: [['說明A']] }, { name: '用電量', rows: [['月份', '度數'], ['114年1月', 100]] }]).buffer;
  const b = buildWorkbook([{ name: '填表說明', rows: [['說明B']] }, { name: '冷媒', rows: [['冷媒', '量'], ['R-32', 1.25]] }, { name: '滅火器', rows: [['CO₂', 30]] }]).buffer;
  const { sheets } = readWorkbook(mergeWorkbooks(a, b));
  assert.deepEqual([...sheets.keys()], ['填表說明', '用電量', '冷媒', '滅火器']);
  assert.equal(sheets.get('填表說明').cells.get('A1'), '說明A');
  assert.equal(sheets.get('用電量').cells.get('A2'), '114年1月');
  assert.equal(sheets.get('冷媒').cells.get('A2'), 'R-32');
  assert.equal(Number(sheets.get('冷媒').cells.get('B2')), 1.25);
  assert.equal(sheets.get('滅火器').cells.get('A1'), 'CO₂');
});

test('收集表匯出：只留指定頁籤、拿掉內嵌圖片', async () => {
  const { buildWorkbook, pruneWorkbook, readWorkbook, unzip } = await import('../src/xlsx.js');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const { buffer } = buildWorkbook([{ name: '填表說明', rows: [['說明']] }, { name: '用電量', rows: [['月份'], ['114年1月']], images: [{ data: png, ext: 'png', col: 3, row: 1 }] }, { name: '冷媒', rows: [['R-32']] }]);
  const all = pruneWorkbook(buffer, { images: false });
  assert.deepEqual([...readWorkbook(all).sheets.keys()], ['填表說明', '用電量', '冷媒']);
  assert.ok(![...unzip(all).keys()].some((k) => /^xl\/(media|drawings)\//.test(k)));
  const one = pruneWorkbook(buffer, { keep: new Set(['冷媒']), images: false });
  const s = readWorkbook(one).sheets;
  assert.deepEqual([...s.keys()], ['冷媒']);
  assert.equal(s.get('冷媒').cells.get('A1'), 'R-32');
});
