// 用電量表（依台電電費單）匯出：院所給的 Excel 格式——左邊每個據點／電號一欄、每月一列、合計與清冊原登錄對照，
// 右邊附上每張電費單的內容（PDF 轉圖／照片原圖），開檔就看得到佐證。
// 欄＝外購電力標的的資料來源（一個據點或一組電號一個來源）；只放系統裡的觀測值，不自行補數。
import { q, audit } from './db.js';
import { assertCan } from './authz.js';
import { bad, exclusiveEndToInclusive } from './util.js';
import { buildWorkbook, toRef } from '../xlsx.js';
import { evidencePages } from './evidence.js';
import { readFile } from 'node:fs/promises';

const METRIC = 'elec_purchased_kwh';
const BILL_MAX_DAYS = 62; // 帳單（單月或雙月）；超過視為年度彙總（清冊原登錄）
const SPARE_COLS = 2;
const IMG_W = 900; // 佐證圖在 Excel 裡的顯示寬度（像素）
const COL_PX = 64; // 預設欄寬約 64 像素
const MAX_PAGES_PER_FILE = 3;

const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const roc = (y) => y - 1911;
const monthKey = (y, m) => `${y}-${String(m).padStart(2, '0')}-01`;

function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1]; const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), ext: 'jpeg' };
      i += 2 + len;
    }
  }
  return null;
}

// 院所一年度的欄、月值、備註、佐證（不含圖片內容）
export function elecUsageModel(ctx, { orgId, year }) {
  if (!orgId) throw bad('請指定院所');
  assertCan(ctx, 'view.internal', orgId);
  year = Number(year); if (!(year >= 2000 && year <= 2100)) throw bad('年度不正確');
  const org = q.get('SELECT id, name FROM organizations WHERE id = ?', orgId);
  const from = `${year}-01-01`; const to = `${year + 1}-01-01`;
  const obs = q.all(`SELECT o.*, s.name AS source_name, s.location AS source_location, s.note AS source_note, s.source_type, s.created_at AS source_created
    FROM observations o JOIN assets a ON a.id = o.asset_id JOIN data_sources s ON s.id = o.source_id
    WHERE o.org_id = ? AND a.domain = 'electricity' AND o.metric_code = ? AND o.quality_status <> 'superseded' AND o.period_start < ? AND o.period_end > ?
      AND o.value_std IS NOT NULL ORDER BY o.period_start`, orgId, METRIC, to, from);
  const bills = obs.filter((o) => days(o.period_start, o.period_end) <= BILL_MAX_DAYS);
  const annual = obs.filter((o) => days(o.period_start, o.period_end) > BILL_MAX_DAYS);
  // 欄：電費單來源（有帳單的來源＋類型為電費單、還沒有資料的來源），依建立先後
  const srcRows = q.all(`SELECT s.id, s.name, s.location, s.note, s.created_at FROM data_sources s JOIN assets a ON a.id = s.asset_id
    WHERE s.org_id = ? AND a.domain = 'electricity' AND s.active = 1 AND s.source_type = 'bill' ORDER BY s.created_at`, orgId);
  const cols = new Map(srcRows.map((s) => [s.id, { id: s.id, name: s.name, location: s.location, note: s.note }]));
  for (const o of bills) if (!cols.has(o.source_id)) cols.set(o.source_id, { id: o.source_id, name: o.source_name, location: o.source_location, note: o.source_note });
  const colList = [...cols.values()];
  const idx = new Map(colList.map((c, i) => [c.id, i]));

  const months = Array.from({ length: 12 }, (_, i) => ({ key: monthKey(year, i + 1), label: `${roc(year)}年${i + 1}月`, values: colList.map(() => null), notes: [] }));
  const evidence = []; const evIndex = new Map();
  const evOf = (oid) => q.all(`SELECT e.id, e.filename, e.mime, e.sha256 FROM observation_evidence oe JOIN evidence_files e ON e.id = oe.evidence_id WHERE oe.observation_id = ? ORDER BY e.uploaded_at`, oid);
  for (const o of bills) {
    const ci = idx.get(o.source_id);
    const parts = o.period_start.slice(8) === '01' && o.period_end.slice(8) === '01' && days(o.period_start, o.period_end) <= 31
      ? [{ month: o.period_start, value: o.value_std, alloc: false }]
      : q.all("SELECT period_start, value FROM transformed_values WHERE observation_id = ? AND rule_code = 'alloc.daily_prorata' ORDER BY period_start", o.id)
        .map((t) => ({ month: t.period_start, value: t.value, alloc: true }));
    const evs = evOf(o.id).map((e) => {
      if (!evIndex.has(e.id)) { evIndex.set(e.id, evidence.length + 1); evidence.push({ ...e, no: evidence.length + 1, column: colList[ci].name, period: [o.period_start, o.period_end], months: parts.map((p) => `${roc(Number(p.month.slice(0, 4)))}年${Number(p.month.slice(5, 7))}月`) }); }
      return `E${evIndex.get(e.id)}`;
    });
    for (const p of parts) {
      const m = months.find((x) => x.key === p.month); if (!m) continue;
      m.values[ci] = (m.values[ci] || 0) + p.value;
      const label = [o.note, evs.length ? `佐證 ${evs.join('、')}` : '無佐證', p.alloc ? `依天數分攤（${o.period_start}～${o.period_end}）` : null].filter(Boolean).join('；');
      m.notes.push(`${colList[ci].name}：${label}`);
    }
  }
  const annualKwh = annual.length ? annual.reduce((s, o) => s + o.value_std, 0) : null;
  return { org, year, cols: colList, months, evidence, annualKwh, annualNote: annual.map((o) => `${o.period_start}～${exclusiveEndToInclusive(o.period_end)}，${{ import: '檔案匯入', manual: '人工登錄', api: '自動介接', ocr: '辨識確認' }[o.method] || o.method}`).join('；') };
}

export async function elecUsageWorkbook(ctx, { orgId, year }) {
  const m = elecUsageModel(ctx, { orgId, year });
  const nCol = Math.max(m.cols.length, 1) + SPARE_COLS;
  const L = (i) => toRef(i + 1, 1).replace(/\d+$/, ''); // 0 起算欄號 → 欄字母
  const first = L(1); const last = L(nCol); const tot = L(nCol + 1); const memo = L(nCol + 2);
  const lastCol = nCol + 2; // 0 起算：A(0) + 資料欄 + 合計 + 備註
  const pad = (row) => { const r = row.slice(); while (r.length <= lastCol) r.push(null); return r; };
  const rows = [];
  rows.push(pad([{ v: `${m.org.name} ${roc(m.year)}年度用電量（依台電電費單）`, s: 'title' }]));
  rows.push(pad([{ v: '說明：每個據點（或一組電號）各一欄。月份依電費單「用電期間」歸屬；計費期間不是自然月的帳單依天數比例分攤並在備註註明。數字取自系統登錄的觀測值，右側附每張帳單的內容作為佐證。', s: 'note' }]));
  rows.push(pad([]));
  const head = (label, f, spare = '') => pad([{ v: label, s: 'head' }, ...Array.from({ length: nCol }, (_, i) => ({ v: m.cols[i] ? f(m.cols[i]) : spare, s: 'cell' }))]);
  rows.push(head('據點', (c) => c.name, '（其他電號）'));
  rows.push(head('地址', (c) => c.location || ''));
  rows.push(head('電號', (c) => c.note || ''));
  rows.push(pad([{ v: '用電期間／月份', s: 'head' }, ...Array.from({ length: nCol }, () => ({ v: '用電度數(度)', s: 'head' })), { v: '當月合計(度)', s: 'head' }, { v: '備註', s: 'head' }]));
  const r0 = rows.length + 1;
  for (const mo of m.months) {
    const r = rows.length + 1;
    rows.push(pad([{ v: mo.label, s: 'bold' }, ...Array.from({ length: nCol }, (_, i) => ({ v: mo.values[i] ?? '', s: 'num' })), { f: `SUM(${first}${r}:${last}${r})`, s: 'num' }, { v: mo.notes.join('\n'), s: 'cell' }]));
  }
  const r1 = rows.length; const rs = rows.length + 1;
  rows.push(pad([{ v: '合計(度)', s: 'bold' }, ...Array.from({ length: nCol + 1 }, (_, i) => ({ f: `SUM(${L(i + 1)}${r0}:${L(i + 1)}${r1})`, s: 'boldnum' })), { v: '', s: 'cell' }]));
  const rk = rows.length + 1;
  rows.push(pad([{ v: '合計(千度)', s: 'bold' }, ...Array.from({ length: nCol + 1 }, (_, i) => ({ f: `${L(i + 1)}${rs}/1000`, s: 'boldnum' })), { v: '', s: 'cell' }]));
  const rr = rows.length + 1;
  rows.push(pad([{ v: '清冊原登錄(千度)', s: 'bold' }, ...Array.from({ length: nCol }, () => ({ v: '', s: 'cell' })), { v: m.annualKwh === null ? '' : Math.round(m.annualKwh / 1000 * 10000) / 10000, s: 'num' },
    { v: m.annualKwh === null ? '系統沒有年度彙總值' : `系統裡的年度彙總值（${m.annualNote}）`, s: 'cell' }]));
  rows.push(pad([{ v: '差異(千度)', s: 'bold' }, ...Array.from({ length: nCol }, () => ({ v: '', s: 'cell' })), { f: `IF(${tot}${rs}=0,"待填",IF(${tot}${rr}="","",${tot}${rk}-${tot}${rr}))`, s: 'num' }, { v: '', s: 'cell' }]));
  const rNote = rows.length + 1;
  rows.push(pad([{ v: '註：月份依電費單用電期間歸屬（例：抄表期間 8/1～9/1 的「9 月份電費清單」計入 8 月）。分攤值是系統衍生值，原始帳單數字不覆寫。', s: 'note' }]));
  const rSrc = rows.length + 1;
  rows.push(pad([{ v: `資料來源：台電電費單（系統登錄，附佐證）　匯出：${new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}　匯出者：${ctx.name || ''}`, s: 'note' }]));

  // 右側佐證：每份檔案一個標題格，下面接各頁圖片，往右排
  const images = []; const startCol = lastCol + 2; let col = startCol; const skipped = [];
  for (const e of m.evidence) {
    let pages = [];
    try { pages = (await evidencePages(ctx, e.id, { audited: false })).pages.slice(0, MAX_PAGES_PER_FILE); } catch (err) { skipped.push(`E${e.no} ${e.filename}：${err.message}`); continue; }
    if (!pages.length) { skipped.push(`E${e.no} ${e.filename}：此檔案型態無法轉成圖片，請另開原始檔`); continue; }
    const row0 = rows[0];
    row0[col] = { v: `【佐證附件】E${e.no}：${e.column} ${e.months.join('、')}用電｜${e.filename}｜sha256 ${e.sha256.slice(0, 12)}`, s: 'bold' };
    let y = 1; let maxW = 0;
    for (const [k, p] of pages.entries()) {
      const data = p.data || await readFile(p.path);
      const sz = imageSize(data); if (!sz) continue;
      const w = Math.min(IMG_W, sz.w); const h = Math.round(sz.h * w / sz.w);
      images.push({ col, row: y, data, ext: sz.ext, w, h, name: `E${e.no}-${k + 1}`, descr: `${e.filename} 第 ${k + 1} 頁` });
      y += Math.ceil(h / 20) + 1; maxW = Math.max(maxW, w);
    }
    col += Math.ceil(maxW / COL_PX) + 1;
  }
  if (skipped.length) rows[1][startCol] = { v: `未附圖的佐證：${skipped.join('；')}`, s: 'note' };

  const widths = [16, ...Array.from({ length: nCol }, () => 22), 16, 48];
  const { buffer } = buildWorkbook([{ name: '用電量', rows, cols: widths, images,
    merges: [`A1:${memo}1`, `A2:${memo}2`, `A${rNote}:${memo}${rNote}`, `A${rSrc}:${memo}${rSrc}`], heights: { 2: 45, [rNote]: 30 } }]);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: m.org.id, action: 'export.elec_usage', targetType: 'org', targetId: m.org.id, after: { year: m.year, columns: m.cols.length, evidence: m.evidence.length } });
  return { buffer, filename: `${m.org.name}_${roc(m.year)}年度用電量_依台電電費單.xlsx`, model: m };
}
