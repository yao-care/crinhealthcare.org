// 活動數據收集表（院方 Excel，多個工作表）：匯入進系統、再以同一份檔案為範本匯出。
// 匯入：
//   用電量（每據點／電號每月度數）、用水量（每水表每月度數）、柴油(緊急發電機)（每台每月推估）、公務車汽柴油（每車每月公升）→ 觀測值；
//   冷媒、滅火器 → 標的的「設備清冊」；所有內嵌圖片 → 佐證檔（掛在對應標的），觀測值連到原始活頁簿＋該工作表的圖片。
// 匯出：拿院方原檔當範本，只改資料格（用電、用水、公務車），工作表頁籤、圖片、格式、公式都保留。
import { q, insert, update, newId, nowIso, audit, parseJson, tx } from './db.js';
import { assertCan } from './authz.js';
import { bad, notFound } from './util.js';
import { readWorkbook, patchWorkbook, unzip, zip, parseRef, toRef, mergeWorkbooks, pruneWorkbook } from '../xlsx.js';
import { storeEvidence } from './evidence.js';
import { addObservation } from './observations.js';
import { linkEvidence } from './evidence.js';
import { saveSource } from './sources.js';
import { createAsset } from './assets.js';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const WORKBOOK_KIND = '活動數據收集表';
const pad2 = (n) => String(n).padStart(2, '0');
const monthStart = (y, m) => `${y}-${pad2(m)}-01`;
const monthEnd = (y, m) => (m === 12 ? `${y + 1}-01-01` : `${y}-${pad2(m + 1)}-01`);
const num = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const colL = (c) => toRef(c, 1).replace(/\d+$/, '');

// ── 圖片：工作表 → drawing → media，順便找最近的「附件…」說明格當標題 ──
export function workbookImages(buf) {
  const files = unzip(buf);
  const { sheets } = readWorkbook(buf);
  const rel = (path) => {
    const dir = path.slice(0, path.lastIndexOf('/'));
    const relPath = `${dir}/_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`;
    const xml = files.get(relPath)?.toString('utf8') || '';
    const out = new Map();
    for (const m of xml.matchAll(/<Relationship\b[^>]*\/>/g)) {
      const id = /Id="([^"]+)"/.exec(m[0])?.[1]; let t = /Target="([^"]+)"/.exec(m[0])?.[1];
      if (!id || !t) continue;
      if (t.startsWith('/')) t = t.slice(1);
      else { const parts = dir.split('/'); for (const seg of t.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); } t = parts.join('/'); }
      out.set(id, t);
    }
    return out;
  };
  const list = [];
  for (const [name, sh] of sheets) {
    const drawingPath = [...rel(sh.path).values()].find((t) => /drawings\/drawing\d+\.xml$/.test(t));
    if (!drawingPath || !files.has(drawingPath)) continue;
    const media = rel(drawingPath);
    const xml = files.get(drawingPath).toString('utf8');
    // 說明格：院方表單有兩種排法——說明在圖上方 1~3 列（滅火器、銘牌照片），或在整排圖片下方（冷媒、發電機）。
    // 以該工作表第一張圖判斷：它上方 3 列內有說明 → 上方模式，否則取下方 30 列內最近的。
    const texts = [...sh.cells].filter(([ref, v]) => !sh.formulas.has(ref) && typeof v === 'string' && v.trim().length >= 4 && Number.isNaN(Number(v)))
      .map(([ref, v]) => ({ ...parseRef(ref), text: String(v).replace(/\s+/g, ' ').trim() }));
    const heads = texts.filter((t) => t.row <= 3 && t.text.startsWith('【佐證附件】'));
    const capFor = (col, row, mode) => {
      const near = texts.filter((t) => !t.text.startsWith('【佐證附件】') && Math.abs(t.col - col) <= 1 &&
        (mode === 'above' ? t.text.startsWith('附件') && t.row >= row - 3 && t.row < row : !/[：:]$/.test(t.text) && t.row > row && t.row <= row + 30)).sort((x, y) => Math.abs(x.row - row) - Math.abs(y.row - row) || Math.abs(x.col - col) - Math.abs(y.col - col))[0];
      if (near) return near.text;
      const h = heads.filter((t) => t.col <= col).sort((x, y) => y.col - x.col)[0];
      return h ? h.text.replace(/^【佐證附件】/, '') : null;
    };
    const mine = [];
    let k = 0;
    for (const a of xml.matchAll(/<xdr:(?:oneCellAnchor|twoCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:(?:oneCellAnchor|twoCellAnchor|absoluteAnchor)>/g)) {
      const embed = /r:embed="([^"]+)"/.exec(a[0])?.[1]; if (!embed) continue;
      const target = media.get(embed); const data = target && files.get(target); if (!data) continue;
      const col = Number(/<xdr:from>\s*<xdr:col>(\d+)<\/xdr:col>/.exec(a[0])?.[1] ?? 0) + 1;
      const row = Number(/<xdr:row>(\d+)<\/xdr:row>/.exec(a[0])?.[1] ?? 0) + 1;
      const ext = target.split('.').pop().toLowerCase();
      // 說明格：同一區（左右 3 欄內）、圖片上方 1 列到下方 30 列，取最近的
      mine.push({ sheet: name, no: ++k, col, row, ext: ext === 'jpg' ? 'jpeg' : ext, data });
    }
    if (!mine.length) continue;
    const first = [...mine].sort((x, y) => x.row - y.row || x.col - y.col)[0];
    const hasAbove = texts.some((t) => t.text.startsWith('附件') && Math.abs(t.col - first.col) <= 1 && t.row >= first.row - 3 && t.row < first.row);
    for (const im of mine) list.push({ ...im, caption: capFor(im.col, im.row, hasAbove ? 'above' : 'below') });
  }
  return list;
}

const yearOf = (sheets) => {
  for (const [, sh] of sheets) {
    const t = sh.cells.get('A1') || sh.cells.get('B1') || '';
    const m = /(\d{3})年/.exec(t); if (m) return Number(m[1]) + 1911;
  }
  return null;
};
// 表頭列找欄：回 { col → 名稱 }
const headerCols = (sh, row, from, stopText) => {
  const out = new Map();
  for (let c = from; c < from + 30; c++) {
    const v = sh.cells.get(`${colL(c)}${row}`);
    if (v && stopText.test(v)) break;
    out.set(c, v ? String(v).trim() : '');
  }
  return out;
};
const monthRows = (sh, rocYear) => {
  const out = [];
  for (const [ref, v] of sh.cells) {
    const { col, row } = parseRef(ref); if (col !== 1) continue;
    const m = new RegExp(`^(?:${rocYear}年)?(\\d{1,2})月$`).exec(String(v).trim());
    if (m) out.push({ row, month: Number(m[1]) });
  }
  return out.sort((a, b) => a.row - b.row);
};

function findAsset(orgId, where, ...p) { return q.get(`SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND ${where} ORDER BY created_at LIMIT 1`, orgId, ...p); }
function sourceFor(ctx, assetId, name, extra = {}) {
  const hit = q.get('SELECT * FROM data_sources WHERE asset_id = ? AND name = ? AND active = 1', assetId, name);
  if (hit) return hit.id;
  return saveSource(ctx, { assetId, name, sourceType: extra.sourceType || 'bill', acquisition: 'manual', frequency: '每月', priority: 60, location: extra.location, note: extra.note }).id;
}

// 讀出所有要寫入的列（不寫 DB）：給匯入與測試共用
export function parseCollectWorkbook(buf) {
  const { sheets } = readWorkbook(buf);
  const year = yearOf(sheets); if (!year) throw bad('找不到盤查年度（工作表標題需含「114年」這類字樣）');
  const roc = year - 1911;
  const out = { year, series: [], devices: [] };
  const sh = (n) => sheets.get(n);

  if (sh('用電量')) {
    const s = sh('用電量');
    const hr = [...s.cells].find(([, v]) => v === '據點'); const hRow = hr && parseRef(hr[0]).row;
    const cols = headerCols(s, hRow, 2, /^當月合計/);
    const memoCol = [...s.cells].find(([, v]) => v === '備註'); const mc = memoCol && parseRef(memoCol[0]).col;
    for (const [c, name] of cols) {
      if (!name || /其他電號/.test(name)) continue;
      const meta = { location: s.cells.get(`${colL(c)}${hRow + 1}`) || null, note: s.cells.get(`${colL(c)}${hRow + 2}`) || null };
      for (const { row, month } of monthRows(s, roc)) {
        const v = num(s.cells.get(`${colL(c)}${row}`)); if (v === null) continue;
        out.series.push({ sheet: '用電量', kind: 'electricity', source: name, meta, month, value: v, unit: 'kWh', metric: 'elec_purchased_kwh', cell: `${colL(c)}${row}`, note: mc ? s.cells.get(`${colL(mc)}${row}`) || null : null });
      }
    }
  }
  if (sh('用水量')) {
    const s = sh('用水量');
    const hr = [...s.cells].find(([, v]) => v === '據點'); const hRow = hr && parseRef(hr[0]).row;
    const cols = headerCols(s, hRow, 2, /^當月合計/);
    const memoCol = [...s.cells].find(([, v]) => v === '備註'); const mc = memoCol && parseRef(memoCol[0]).col;
    for (const [c, name] of cols) {
      if (!name) continue;
      const meter = s.cells.get(`${colL(c)}${hRow + 1}`) || '';
      const label = meter ? `${name} ${meter}` : `${name}（${colL(c)} 欄）`;
      for (const { row, month } of monthRows(s, roc)) {
        const v = num(s.cells.get(`${colL(c)}${row}`)); if (v === null) continue;
        // 備註格可能同時寫了好幾個水表，只留本欄據點那一段
        const memo = mc ? String(s.cells.get(`${colL(mc)}${row}`) || '') : '';
        const mine = memo.split(/[；;]/).filter((x) => x.includes(name.replace(/[（(].*$/, ''))).join('；') || memo || null;
        const pm = /(\d{3})\/(\d{1,2})\/(\d{1,2})\s*[~～]\s*(?:(\d{1,2})\/)?(\d{1,2})/.exec(mine || '');
        let period = null;
        if (pm) {
          const y0 = Number(pm[1]) + 1911, m0 = Number(pm[2]), d0 = Number(pm[3]); const m1 = pm[4] ? Number(pm[4]) : m0, d1 = Number(pm[5]);
          const y1 = m1 < m0 ? y0 + 1 : y0;
          const end = new Date(Date.UTC(y1, m1 - 1, d1 + 1)).toISOString().slice(0, 10);
          period = [`${y0}-${pad2(m0)}-${pad2(d0)}`, end];
        }
        out.series.push({ sheet: '用水量', kind: 'water', source: label, meta: { note: meter || null }, month, period, value: v, unit: 'm3', metric: 'water_withdrawal_m3', cell: `${colL(c)}${row}`, note: mine });
      }
    }
  }
  if (sh('柴油(緊急發電機)')) {
    const s = sh('柴油(緊急發電機)');
    const head = [...s.cells].filter(([ref, v]) => /^GP\d/.test(String(v)) && /使用量/.test(String(v)));
    const remark = s.cells.get('A2') || '';
    for (const [ref, v] of head) {
      const { col } = parseRef(ref); const gp = /^(GP\d)/.exec(v)[1];
      for (const { row, month } of monthRows(s, roc)) {
        const val = num(s.cells.get(`${colL(col)}${row}`)); if (val === null) continue;
        out.series.push({ sheet: '柴油(緊急發電機)', kind: 'generator', source: gp, month, value: val, unit: 'L', metric: 'oil_consumption_l', estimated: true, cell: `${colL(col)}${row}`,
          note: `${s.cells.get(`G${row}`) || '依測試時數推估'}：每月測試 ${s.cells.get('D8') || 10} 分鐘 × 額定功率 × ${s.cells.get('H8') || 0.25} L/kWh` });
      }
    }
    void remark;
  }
  if (sh('公務車汽柴油')) {
    const s = sh('公務車汽柴油');
    const hdr = [...s.cells].find(([, v]) => v === '車號'); const hRow = parseRef(hdr[0]).row;
    const monthCols = []; for (let c = 1; c < 40; c++) { const m = /^(\d{1,2})月$/.exec(String(s.cells.get(`${colL(c)}${hRow}`) || '')); if (m) monthCols.push({ c, month: Number(m[1]) }); }
    const find = (t) => { for (let c = 1; c < 40; c++) if (s.cells.get(`${colL(c)}${hRow}`) === t) return c; return null; };
    const cPlate = find('車號'); const cModel = find('車型／用途'); const cFuel = find('油品'); const cMemo = find('備註');
    for (let r = hRow + 1; r < hRow + 60; r++) {
      const plate = s.cells.get(`${colL(cPlate)}${r}`); const fuel = s.cells.get(`${colL(cFuel)}${r}`);
      if (!plate || !/汽油|柴油/.test(fuel || '')) continue;
      const model = cModel ? s.cells.get(`${colL(cModel)}${r}`) || '' : '';
      const memo = cMemo ? s.cells.get(`${colL(cMemo)}${r}`) || '' : '';
      const name = plate === '(未載車號)' ? `未載車號（${fuel}，第 ${r} 列）` : plate;
      for (const { c, month } of monthCols) {
        const v = num(s.cells.get(`${colL(c)}${r}`)); if (v === null) continue;
        out.series.push({ sheet: '公務車汽柴油', kind: 'vehicle', fuel: fuel === '柴油' ? 'diesel' : 'gasoline', source: name, meta: { note: [model, memo].filter(Boolean).join('；') || null }, month, value: v, unit: 'L', metric: 'oil_consumption_l', cell: `${colL(c)}${r}`, note: memo || null });
      }
    }
  }
  if (sh('冷媒')) {
    const s = sh('冷媒');
    for (let r = 4; r < 300; r++) {
      const ref = s.cells.get(`F${r}`); const charge = num(s.cells.get(`G${r}`));
      if (!ref || charge === null || !/^R-/.test(ref)) continue;
      out.devices.push({ sheet: '冷媒', kind: s.cells.get(`D${r}`) === '公務車空調' ? 'vehicle_ac' : 'refrigerant', refrigerant: ref,
        row: { 項次: s.cells.get(`B${r}`), 位置: s.cells.get(`C${r}`) || '', 設備: s.cells.get(`D${r}`) || '', 型號: (s.cells.get(`E${r}`) || '').replace(/\n/g, ' '), 冷媒: ref,
          '初始量(kg)': charge, '114年填充量(kg)': num(s.cells.get(`H${r}`)), 數量: num(s.cells.get(`I${r}`)), 排放因子: num(s.cells.get(`J${r}`)), 使用年比率: num(s.cells.get(`K${r}`)),
          設備類型: s.cells.get(`L${r}`) || '', '活動數據(kg)': num(s.cells.get(`M${r}`)), 備註: s.cells.get(`P${r}`) || '' } });
    }
  }
  if (sh('滅火器')) {
    const s = sh('滅火器');
    for (let r = 5; r < 60; r++) {
      const kind = s.cells.get(`C${r}`); if (!kind) continue;
      out.devices.push({ sheet: '滅火器', kind: 'extinguisher', row: { 項次: s.cells.get(`A${r}`), 位置: s.cells.get(`B${r}`) || '', 設備: kind, 藥劑: s.cells.get(`D${r}`) || '',
        '單具容量(kg)': num(s.cells.get(`E${r}`)), 數量: num(s.cells.get(`F${r}`)), '總容量(kg)': num(s.cells.get(`G${r}`)), '114年充填量(kg)': num(s.cells.get(`H${r}`)),
        充填日期: s.cells.get(`I${r}`) || '', 備註: s.cells.get(`J${r}`) || '' } });
    }
  }
  return out;
}

// ── 匯入 ──
export async function importCollectWorkbook(ctx, { orgId, evidenceId }) {
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', evidenceId); if (!ev) throw notFound('檔案');
  orgId = orgId || ev.org_id; if (ev.org_id !== orgId) throw bad('檔案不屬於此院所');
  assertCan(ctx, 'obs.write', orgId); assertCan(ctx, 'source.write', orgId);
  const buf = await readFile(ev.storage_key);
  const parsed = parseCollectWorkbook(buf);
  const { year } = parsed;
  if (ev.kind !== WORKBOOK_KIND) update('evidence_files', ev.id, { kind: WORKBOOK_KIND, note: ev.note || `${year - 1911} 年活動數據收集表（院方彙整）` });

  const elec = findAsset(orgId, "domain = 'electricity' AND asset_type = 'power_account'");
  let water = findAsset(orgId, "domain = 'water' AND asset_type IN ('water_account','water_meter')");
  const gens = q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'generator'", orgId);
  const veh = (fuel) => q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'vehicle'", orgId).find((a) => parseJson(a, ['attrs']).attrs?.fuel === fuel);
  const refAsset = (r) => q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND domain = 'gas' AND asset_type <> 'vehicle_ac'", orgId).find((a) => parseJson(a, ['attrs']).attrs?.refrigerant === r);
  const vac = findAsset(orgId, "asset_type = 'vehicle_ac'");
  const ext = findAsset(orgId, "asset_type = 'fire_extinguisher'");

  // 圖片 → 佐證（掛到該工作表對應的標的）
  const sheetAsset = { 用電量: elec, 用水量: null, '柴油(緊急發電機)': findAsset(orgId, "asset_type = 'fuel_tank'"), 公務車汽柴油: veh('gasoline'), 冷媒: refAsset('R-134a'), 滅火器: ext, '附件-設備銘牌照片': null };
  if (parsed.series.some((x) => x.kind === 'water') && !water) {
    const item = q.get("SELECT id FROM inventory_items WHERE code = 'WAT-TAP'");
    const site = q.get('SELECT id FROM sites WHERE org_id = ? ORDER BY created_at LIMIT 1', orgId);
    const created = createAsset(ctx, { orgId, siteId: site?.id, itemId: item?.id, domain: 'water', assetType: 'water_account', name: '自來水（依水費單）' }, { skipCheck: true });
    water = q.get('SELECT * FROM assets WHERE id = ?', created.id || created);
  }
  sheetAsset.用水量 = water;
  // 圖說寫了哪台設備就掛哪個標的（GP1～3 → 該台發電機；R-32、R-410A… → 該冷媒的標的），沒寫才用工作表預設
  const assetFor = (im) => {
    const c = String(im.caption || '');
    const gp = /GP\s*(\d)/i.exec(c); if (gp) { const g = gens.find((x) => x.name.includes(`GP${gp[1]}`)); if (g) return g; }
    if (/公務車空調|車用空調/.test(c)) return vac || sheetAsset[im.sheet];
    const rf = /R-?\s?(\d{2,3}[A-Za-z]?)/.exec(c);
    if (rf && !/冷卻水塔/.test(c)) { const code = `R-${rf[1]}`.toLowerCase(); const a = q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND domain = 'gas' AND asset_type <> 'vehicle_ac'", orgId).find((x) => String(parseJson(x, ['attrs']).attrs?.refrigerant || '').toLowerCase() === code); if (a) return a; }
    if (/滅火器/.test(c)) return ext || sheetAsset[im.sheet];
    return sheetAsset[im.sheet] || null;
  };
  const images = workbookImages(buf);
  const imgBySheet = new Map();
  for (const im of images) {
    const fname = `${parsed.year - 1911}收集表_${im.sheet}_${im.caption ? im.caption.replace(/[\\/:*?"<>|]/g, '').slice(0, 60) : `圖${im.no}`}.${im.ext === 'jpeg' ? 'jpg' : im.ext}`;
    try {
      const r = await storeEvidence(ctx, { orgId, filename: fname, data: im.data, confidentiality: 'internal', kind: `收集表附圖（${im.sheet}）`, note: im.caption || `${ev.filename} › ${im.sheet} 第 ${im.no} 張圖（${colL(im.col)}${im.row}）`, assetId: assetFor(im)?.id });
      // 同一張圖先前已存過（例：冷媒頁與銘牌頁重複放）：掛到圖說指定的標的
      const want = assetFor(im)?.id;
      if (r.duplicate && want) { const cur = q.get('SELECT asset_id, note FROM evidence_files WHERE id = ?', r.id); if (cur.asset_id !== want) update('evidence_files', r.id, { asset_id: want, note: cur.note || im.caption || null }); }
      if (!imgBySheet.has(im.sheet)) imgBySheet.set(im.sheet, []);
      if (!imgBySheet.get(im.sheet).includes(r.id)) imgBySheet.get(im.sheet).push(r.id);
    } catch { /* 單張圖存不進去（型態不支援）不影響其他 */ }
  }

  const stats = { created: 0, duplicate: 0, new_version: 0, skipped: [], images: images.length, devices: 0 };
  for (const s of parsed.series) {
    let asset = null; let sourceName = s.source; let extra = { note: s.meta?.note, location: s.meta?.location };
    if (s.kind === 'electricity') asset = elec;
    else if (s.kind === 'water') asset = water;
    else if (s.kind === 'generator') { asset = gens.find((g) => g.name.includes(s.source)); sourceName = '活動數據收集表（推估）'; extra = { sourceType: 'record', note: '每月測試時數 × 額定功率 × 單位耗油率' }; }
    else if (s.kind === 'vehicle') { asset = veh(s.fuel); extra.sourceType = 'record'; }
    if (!asset) { stats.skipped.push(`${s.sheet} ${s.source}：系統裡找不到對應標的`); continue; }
    const sourceId = sourceFor(ctx, asset.id, sourceName, extra);
    const key = `wb:${s.sheet}:${s.source}:${monthStart(year, s.month)}`;
    const [p0, p1] = s.period || [monthStart(year, s.month), monthEnd(year, s.month)];
    // 同一來源同月份已有帳單登錄（例：先登錄的單張電費單）就不重複建
    const existing = q.get(`SELECT id FROM observations WHERE asset_id = ? AND source_id = ? AND metric_code = ? AND period_start = ? AND period_end = ? AND quality_status <> 'superseded'`,
      asset.id, sourceId, s.metric, p0, p1);
    const evs = [ev.id, ...(imgBySheet.get(s.sheet) || [])];
    if (existing && !q.get('SELECT 1 FROM observations WHERE id = ? AND source_record_key = ?', existing.id, key)) {
      for (const e of evs) linkEvidence(existing.id, e);
      stats.duplicate++; continue;
    }
    const r = addObservation(ctx, { assetId: asset.id, metricCode: s.metric, periodStart: p0, periodEnd: p1, rawValue: String(s.value), rawUnit: s.unit,
      valueState: s.estimated ? 'estimated' : 'measured', sourceId, sourceRecordKey: key, note: [s.note, `${ev.filename} › ${s.sheet}!${s.cell}`].filter(Boolean).join('；'),
      boundaryNote: s.kind === 'generator' ? null : `${s.source}` }, { method: 'import', evidenceIds: evs });
    stats[r.status] = (stats[r.status] || 0) + 1;
  }
  // 設備清冊：存到標的（不另建標的，盤點數不變）
  const groups = new Map();
  for (const d of parsed.devices) {
    const a = d.kind === 'extinguisher' ? ext : d.kind === 'vehicle_ac' ? vac : refAsset(d.refrigerant);
    if (!a) { stats.skipped.push(`${d.sheet} ${d.row.型號 || d.row.設備}：找不到 ${d.refrigerant || ''} 標的`); continue; }
    if (!groups.has(a.id)) groups.set(a.id, { a, rows: [] });
    groups.get(a.id).rows.push(d.row);
  }
  for (const { a, rows } of groups.values()) {
    const attrs = parseJson(a, ['attrs']).attrs || {};
    Object.assign(attrs, putRoster(attrs, { year, from: ev.filename, evidenceId: ev.id, rows }));
    update('assets', a.id, { attrs: JSON.stringify(attrs), updated_at: nowIso() });
    stats.devices += rows.length;
  }
  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'collect_workbook.import', targetType: 'evidence', targetId: ev.id, after: { year, ...stats, skipped: stats.skipped.slice(0, 20) } });
  return { year, ...stats };
}

// ── 匯出：院方原檔當範本，資料格換成系統裡的值 ──
export async function exportCollectWorkbook(ctx, { orgId, year, evidenceId }) {
  assertCan(ctx, 'view.internal', orgId);
  const ev = evidenceId ? q.get('SELECT * FROM evidence_files WHERE id = ? AND org_id = ?', evidenceId, orgId)
    : q.get('SELECT * FROM evidence_files WHERE org_id = ? AND kind = ? ORDER BY uploaded_at DESC LIMIT 1', orgId, WORKBOOK_KIND);
  if (!ev) throw notFound('活動數據收集表範本');
  const buf = await readFile(ev.storage_key);
  const parsed = parseCollectWorkbook(buf);
  year = Number(year) || parsed.year;
  const { sheets } = readWorkbook(buf);
  const patches = new Map();
  const put = (sheet, ref, v) => { if (!patches.has(sheet)) patches.set(sheet, new Map()); patches.get(sheet).set(ref, v); };
  const roc = year - 1911;
  // 先把範本裡這些資料格清空，再填系統值（避免舊值殘留）
  for (const s of parsed.series) if (s.kind !== 'generator') put(s.sheet, s.cell, '');
  const val = (assetId, sourceName, metric, m, sheet) => {
    // 來源改過名字也要對得到，所以只看紀錄鍵（鍵裡已含收集表上的來源名稱）
    const byKey = sheet && q.get(`SELECT o.value_std FROM observations o JOIN data_sources s ON s.id = o.source_id WHERE o.asset_id = ? AND o.metric_code = ? AND o.source_record_key = ? AND o.quality_status <> 'superseded' AND o.value_std IS NOT NULL ORDER BY o.version DESC LIMIT 1`,
      assetId, metric, `wb:${sheet}:${sourceName}:${monthStart(year, m)}`);
    if (byKey) return byKey.value_std;
    const rows = q.all(`SELECT o.value_std FROM observations o JOIN data_sources s ON s.id = o.source_id WHERE o.asset_id = ? AND s.name = ? AND o.metric_code = ? AND o.period_start = ? AND o.period_end = ? AND o.quality_status <> 'superseded' AND o.value_std IS NOT NULL ORDER BY o.submitted_at DESC`,
      assetId, sourceName, metric, monthStart(year, m), monthEnd(year, m));
    return rows.length ? rows[0].value_std : null;
  };
  const elec = findAsset(orgId, "domain = 'electricity' AND asset_type = 'power_account'");
  const water = findAsset(orgId, "domain = 'water' AND asset_type IN ('water_account','water_meter')");
  const vehs = q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'vehicle'", orgId);
  let filled = 0;
  for (const s of parsed.series) {
    if (s.kind === 'generator') continue; // 公式格，Excel 自己算
    const { col, row } = parseRef(s.cell);
    const assetId = s.kind === 'electricity' ? elec?.id : s.kind === 'water' ? water?.id : vehs.find((a) => parseJson(a, ['attrs']).attrs?.fuel === s.fuel)?.id;
    const v = assetId ? val(assetId, s.source, s.metric, s.month, s.sheet) : null;
    if (v !== null) { put(s.sheet, toRef(col, row), v); filled++; }
  }
  // 系統裡有、範本沒有的月份（例：新登錄的帳單）也寫進用電量對應格
  const ue = sheets.get('用電量');
  if (ue && elec) {
    const hr = [...ue.cells].find(([, v]) => v === '據點'); const hRow = hr && parseRef(hr[0]).row;
    const cols = headerCols(ue, hRow, 2, /^當月合計/);
    for (const [c, name] of cols) {
      if (!name || /其他電號/.test(name)) continue;
      for (const { row, month } of monthRows(ue, roc)) {
        const v = val(elec.id, name, 'elec_purchased_kwh', month, '用電量');
        if (v !== null) { put('用電量', `${colL(c)}${row}`, v); }
      }
    }
  }
  const patched = patchWorkbook(buf, patches).buffer;
  // 資料格換了值，合計公式的快取值就舊了：要 Excel 開檔時整本重算
  const files = unzip(patched);
  const wbx = files.get('xl/workbook.xml').toString('utf8');
  files.set('xl/workbook.xml', Buffer.from(/<calcPr\b/.test(wbx) ? wbx.replace(/<calcPr\b(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"') : wbx.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>'), 'utf8'));
  const buffer = zip(files);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'export.collect_workbook', targetType: 'evidence', targetId: ev.id, after: { year, filled } });
  const base = ev.filename.replace(/\.xlsx$/i, '');
  return { buffer, filename: `${base}_系統匯出_${new Date().toISOString().slice(0, 10)}.xlsx`, filled };
}

export function listCollectWorkbooks(ctx, { orgId }) {
  assertCan(ctx, 'view.internal', orgId);
  return q.all('SELECT id, filename, note, size, uploaded_at FROM evidence_files WHERE org_id = ? AND kind = ? ORDER BY uploaded_at DESC', orgId, WORKBOOK_KIND);
}
// 院方把一份收集表拆成 A、B 檔上傳：合成一份頁籤清單（依檔名排；同名頁籤留最新上傳那份），給左欄導覽用
// 拆檔清單：依檔名排；同檔名重新上傳過的只留最新那份
function workbookParts(ctx, orgId) {
  const latest = new Map();
  for (const f of listCollectWorkbooks(ctx, { orgId })) if (!latest.has(f.filename)) latest.set(f.filename, f);
  return [...latest.values()].sort((a, b) => a.filename.localeCompare(b.filename));
}
// 盤點項目對應收集表的頁籤（保管者只下載自己負責的那幾頁）
const SHEET_OF_ITEM = { 'ELE-GRID': ['用電量'], 'GAS-LPG': ['廚房瓦斯'], 'GAS-NG': ['廚房瓦斯'], 'WAT-SEPTIC': ['水肥-人時彙整表'], 'ACT-STAFF': ['水肥-人時彙整表'],
  'WAT-TAP': ['用水量'], 'GAS-MED': ['醫用氣體'], 'ACT-WASTE': ['廢棄物'], 'REF-WASTE': ['廢棄物'], 'OIL-GEN': ['柴油(緊急發電機)'], 'OIL-VEH': ['公務車汽柴油'], 'GAS-REF': ['冷媒'], 'GAS-FIRE': ['滅火器'] };
export function sheetsForAsset(a) {
  const code = a.item_code || q.get('SELECT code FROM inventory_items WHERE id = ?', a.item_id)?.code;
  const out = [...(SHEET_OF_ITEM[code] || [])];
  if (a.asset_type === 'vehicle_ac') out.push('公務車汽柴油'); // 車用冷媒記在公務車頁
  return out;
}
// 每個標的對應的頁籤（只列收集表裡真的有的頁籤）
export async function assetSheets(ctx, { orgId, mine }) {
  assertCan(ctx, 'view.internal', orgId);
  const have = new Set((await collectSheets(ctx, { orgId })).map((x) => x.name));
  const list = q.all(`SELECT * FROM assets WHERE org_id = ? AND status = 'active'${mine ? ' AND owner_user_id = ?' : ''}`, orgId, ...(mine ? [ctx.userId] : []));
  return Object.fromEntries(list.map((a) => [a.id, sheetsForAsset(a).filter((n) => have.has(n))]).filter(([, v]) => v.length));
}
// 匯出合併成一本：每個拆檔各自填好系統值，再把後面檔案的頁籤接到第一份後面（同名頁籤留前面那份）
// sheets：只留這幾個頁籤；assetIds／mine：依盤點項目換算頁籤。匯出一律不帶內嵌圖片（佐證在系統裡看），欄位與原檔相同
export async function exportCollectWorkbookMerged(ctx, { orgId, year, sheets, assetIds, mine }) {
  let keep = sheets?.length ? new Set(sheets) : null;
  if (assetIds?.length || mine) {
    const list = mine ? q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND owner_user_id = ?", orgId, ctx.userId)
      : q.all(`SELECT * FROM assets WHERE org_id = ? AND id IN (${assetIds.map(() => '?').join(',')})`, orgId, ...assetIds);
    keep = new Set(list.flatMap(sheetsForAsset));
    if (!keep.size) throw bad('這些項目在收集表裡沒有對應的頁籤');
  }
  const files = workbookParts(ctx, orgId);
  if (!files.length) throw notFound('活動數據收集表範本');
  let out = null; let filled = 0; let name = '';
  for (const f of files) {
    const r = await exportCollectWorkbook(ctx, { orgId, year, evidenceId: f.id });
    filled += r.filled || 0;
    if (!out) { out = r.buffer; name = f.filename.replace(/\.xlsx$/i, '').replace(/[_-]?[A-Z]$/, ''); } else out = mergeWorkbooks(out, r.buffer);
  }
  const part = keep ? `_${[...keep].join('、').slice(0, 40)}` : '';
  return { buffer: pruneWorkbook(out, { keep, images: false }), filename: `${name}${part}_系統匯出_${new Date().toISOString().slice(0, 10)}.xlsx`, filled };
}
export async function collectSheets(ctx, { orgId }) {
  const files = workbookParts(ctx, orgId);
  const { evidenceSheets } = await import('./evidence.js');
  const byName = new Map();
  for (const f of files) {
    const { sheets } = await evidenceSheets(ctx, f.id, { audited: false });
    for (const sh of sheets) {
      const prev = byName.get(sh.name);
      if (!byName.has(sh.name)) byName.set(sh.name, { name: sh.name, evidenceId: f.id, filename: f.filename, images: sh.images.length });
    }
  }
  return [...byName.values()];
}
void insert; void newId; void tx;

// ── 收集表頁籤在系統裡的呈現：數值讀系統觀測值（不是原檔格子），設備讀標的清冊，附圖讀佐證 ──
const parsedCache = new Map(); // sha → { parsed, sheets }（同一份檔案切頁籤不必每次解析）
async function parsedOf(ev) {
  const hit = parsedCache.get(ev.sha256); if (hit) return hit;
  const buf = await readFile(ev.storage_key);
  const out = { parsed: parseCollectWorkbook(buf), sheets: readWorkbook(buf).sheets, images: workbookImages(buf) };
  parsedCache.set(ev.sha256, out); if (parsedCache.size > 3) parsedCache.delete(parsedCache.keys().next().value);
  return out;
}
const sha256hex = (b) => createHash('sha256').update(b).digest('hex');
const ownerOf = (a) => (a?.owner_user_id ? q.get('SELECT display_name, unit FROM users WHERE id = ?', a.owner_user_id) : null);
const assetBrief = (a) => (a ? { id: a.id, name: a.name, owner: ownerOf(a) } : null);

// 設備清冊分年度：attrs.devices 放最新一年，較早的年度放 attrs.devicesHistory（同年度覆蓋，不會讓舊年度蓋掉新年度）
export function putRoster(attrs, roster) {
  const all = [attrs.devices, ...(attrs.devicesHistory || [])].filter((d) => d?.year && d.year !== roster.year);
  const sorted = [roster, ...all].sort((x, y) => y.year - x.year);
  return { devices: sorted[0], devicesHistory: sorted.slice(1) };
}
export function rosterFor(attrs, year) {
  const all = [attrs?.devices, ...(attrs?.devicesHistory || [])].filter(Boolean);
  return all.find((d) => d.year === year) || attrs?.devices || null;
}

export async function collectSheetData(ctx, { orgId, name }) {
  assertCan(ctx, 'view.internal', orgId);
  const list = await collectSheets(ctx, { orgId });
  const meta = list.find((x) => x.name === name); if (!meta) throw notFound('收集表頁籤');
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', meta.evidenceId);
  const { parsed, sheets, images } = await parsedOf(ev);
  const sh = sheets.get(name);
  const year = parsed.year; const roc = year - 1911;
  const texts = sh ? [...sh.cells].filter(([, v]) => typeof v === 'string' && v.trim()) : [];
  const title = sh?.cells.get('A1') || sh?.cells.get('B1') || name;
  const intro = (texts.find(([, v]) => /^說明[:：]/.test(v) && v.length > 6) || [])[1] || null;
  const sourceLine = (texts.find(([, v]) => /^資料來源[:：]/.test(v)) || texts.find(([, v]) => /資料來源[:：]|保存單位[:：]/.test(v) && v.length > 10) || [])[1] || null;
  const out = { name, title, year, intro, sourceLine, file: { id: ev.id, filename: ev.filename } };

  // 附圖 → 系統佐證（同一張圖存過就是那一筆）
  const evs = images.filter((im) => im.sheet === name).map((im) => {
    const e = q.get('SELECT e.id, e.filename, e.note, e.asset_id, a.name AS asset_name FROM evidence_files e LEFT JOIN assets a ON a.id = e.asset_id WHERE e.org_id = ? AND e.sha256 = ?', orgId, sha256hex(im.data));
    return e ? { id: e.id, filename: e.filename, note: im.caption || e.note, assetId: e.asset_id, assetName: e.asset_name } : null;
  }).filter(Boolean);
  out.evidence = evs;

  const series = parsed.series.filter((s) => s.sheet === name);
  if (series.length) {
    const elec = findAsset(orgId, "domain = 'electricity' AND asset_type = 'power_account'");
    const water = findAsset(orgId, "domain = 'water' AND asset_type IN ('water_account','water_meter')");
    const gens = q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'generator'", orgId);
    const veh = (fuel) => q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'vehicle'", orgId).find((a) => parseJson(a, ['attrs']).attrs?.fuel === fuel);
    const cols = new Map();
    for (const s of series) {
      if (cols.has(s.source)) continue;
      const asset = s.kind === 'electricity' ? elec : s.kind === 'water' ? water : s.kind === 'generator' ? gens.find((g) => g.name.includes(s.source)) : veh(s.fuel);
      cols.set(s.source, { key: s.source, label: s.source, kind: s.kind, fuel: s.fuel || null, note: s.meta?.note || null, location: s.meta?.location || null, asset: assetBrief(asset), unit: s.unit, metric: s.metric,
        sourceName: s.kind === 'generator' ? '活動數據收集表（推估）' : s.source });
    }
    const cell = (c, m) => {
      if (!c.asset) return null;
      const key = `wb:${name}:${c.key}:${monthStart(year, m)}`;
      const pick = 'o.id, o.value_std, o.std_unit, o.raw_value, o.raw_unit, o.quality_status, o.value_state, o.period_start, o.period_end, o.note';
      const o = q.get(`SELECT ${pick} FROM observations o WHERE o.asset_id = ? AND o.source_record_key = ? AND o.quality_status <> 'superseded' ORDER BY o.version DESC LIMIT 1`, c.asset.id, key)
        || q.get(`SELECT ${pick} FROM observations o JOIN data_sources s ON s.id = o.source_id WHERE o.asset_id = ? AND s.name = ? AND o.metric_code = ? AND o.period_start >= ? AND o.period_start < ? AND o.quality_status <> 'superseded' ORDER BY o.submitted_at DESC LIMIT 1`,
          c.asset.id, c.sourceName, c.metric, monthStart(year, m), monthEnd(year, m));
      return o ? { obsId: o.id, value: o.raw_value != null ? Number(o.raw_value) : o.value_std, unit: o.raw_unit || o.std_unit, status: o.quality_status, state: o.value_state, period: [o.period_start, o.period_end], note: o.note } : null;
    };
    const columns = [...cols.values()];
    const months = Array.from({ length: 12 }, (_, i) => i + 1);
    const rows = months.map((m) => ({ month: m, label: `${roc}年${m}月`, cells: Object.fromEntries(columns.map((c) => [c.key, cell(c, m)])) }));
    // 公務車：每車一列、月份當欄（跟院方表一樣好對照）；其他：月份一列、來源當欄
    out.kind = name === '公務車汽柴油' ? 'monthly-by-row' : 'monthly';
    out.columns = columns.map(({ sourceName, metric, ...c }) => c);
    out.rows = rows;
    out.months = months.map((m) => `${m}月`);
    return out;
  }
  const devAssets = name === '冷媒'
    ? q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND domain = 'gas' AND asset_type <> 'fire_extinguisher'", orgId)
    : name === '滅火器' ? q.all("SELECT * FROM assets WHERE org_id = ? AND status = 'active' AND asset_type = 'fire_extinguisher'", orgId) : [];
  const groups = devAssets.map((a) => ({ asset: assetBrief(a), devices: rosterFor(parseJson(a, ['attrs']).attrs, year) })).filter((g) => g.devices?.rows?.length)
    .map((g) => ({ asset: g.asset, year: g.devices.year, rows: g.devices.rows }));
  if (groups.length) { out.kind = 'devices'; out.groups = groups; return out; }
  if (name === '填表說明') {
    // 說明頁中間的「項次／工作表／對應排放源／建議提供單位／需附佐證」整理成表格，其餘是條列說明
    out.kind = 'text';
    const hd = texts.find(([, v]) => v.trim() === '工作表');
    const used = new Set(['A1']);
    if (hd) {
      const hRow = parseRef(hd[0]).row;
      const cols = []; for (let c = 1; c <= 12; c++) { const v = sh.cells.get(`${colL(c)}${hRow}`); if (v) cols.push({ c, label: String(v).trim() }); }
      const rows = [];
      for (let r = hRow + 1; r < hRow + 40; r++) {
        const vals = cols.map(({ c }) => sh.cells.get(`${colL(c)}${r}`) ?? '');
        if (!vals.some((v) => String(v).trim())) break;
        if (!/^\d+$/.test(String(vals[0]).trim())) break;
        rows.push(Object.fromEntries(cols.map((x, i) => [x.label, vals[i]])));
        for (const { c } of cols) used.add(`${colL(c)}${r}`);
      }
      for (const { c } of cols) used.add(`${colL(c)}${hRow}`);
      out.table = { head: cols.map((x) => x.label), rows };
    }
    out.lines = texts.filter(([ref]) => !used.has(ref)).map(([, v]) => v).filter((v) => v.trim() !== '—');
    return out;
  }
  if (evs.length) { out.kind = 'gallery'; return out; }
  // 院方沒填：列出這頁要的資料與保存單位，對應標的有保管者就帶出來
  const codes = Object.entries(SHEET_OF_ITEM).filter(([, v]) => v.includes(name)).map(([k]) => k);
  const related = codes.length ? q.all(`SELECT a.* FROM assets a JOIN inventory_items i ON i.id = a.item_id WHERE a.org_id = ? AND a.status = 'active' AND i.code IN (${codes.map(() => '?').join(',')})`, orgId, ...codes) : [];
  const heads = sh ? [...sh.cells].filter(([ref, v]) => typeof v === 'string' && v.trim() && parseRef(ref).row > 2 && parseRef(ref).row < 12 && v.length < 30 && !/^\d{1,2}月$|^月份$|^合計$|^換算$/.test(v.trim())).map(([, v]) => v) : [];
  out.kind = 'empty'; out.fields = [...new Set(heads)].slice(0, 30); out.assets = related.map(assetBrief);
  return out;
}
