// 盤查總表「院方原檔格式」匯出：拿該院該年度自己的盤查工作簿當範本，表頭、欄位、公式、樣式、圖片原封不動，
// 只有平台數值和原檔不同的格子才改寫。對不回原檔格子的資料不硬塞，列在最後的「平台對照」頁（notes）。
//
//   802、804、814   觀測的來源鍵帶「頁籤!列號」（wb802-2025:5. 公務車_汽油!2:…）→ 改過的值寫回那一列
//   803（2023）     ghg_sheet_rows 存原檔每一列 → 線上改過／新增／刪除的列寫回
//   803（2026 起）  平台數據另由帳單、收據登錄 → 依電號、水號、車號＋月份等對到原檔的列，逐項比對
//   818             活動數據收集表（A、B 檔合一本）；沒有當年度原檔時沿用最近一份，年度字樣換成當年、資料格重填
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { q } from './db.js';
import { j, round, allocateMonthly, exclusiveEndToInclusive } from './util.js';
import { readWorkbook, patchWorkbook, unzip, zip, parseRef, toRef, mergeWorkbooks, pruneWorkbook } from '../xlsx.js';
import { exportCollectWorkbook, listCollectWorkbooks, rosterFor } from './collect-workbook.js';

const n = (v) => { if (v === undefined || v === null || String(v).trim() === '') return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
const same = (a, b, eps = 0.006) => Math.abs((a || 0) - (b || 0)) <= eps;
const serial = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
const fromSerial = (v) => new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000).toISOString().slice(0, 10);
const r6 = (v) => round(v, 6);

const NAME_RE = /(20\d\d)[^/]*溫室氣體盤查(?:表|工作簿|清冊)/;
// 同一年度收過好幾版時用頁籤最齊的那一版（承辦可能只交回填報頁，沒有彙整頁）；一樣齊就用最新的
const tabCount = new Map();
function fullest(list) {
  if (list.length < 2) return list[0];
  for (const f of list) if (!tabCount.has(f.id)) {
    let c = 0; try { c = (unzip(readFileSync(f.storage_key)).get('xl/workbook.xml').toString('utf8').match(/<sheet\b/g) || []).length; } catch { /* 檔案讀不到：排最後 */ }
    if (c) tabCount.set(f.id, c);
  }
  return list.reduce((a, b) => ((tabCount.get(b.id) || 0) > (tabCount.get(a.id) || 0) ? b : a));
}
// 該院該年度的原檔：{ mode, year（範本年度）, files }；沒有就回 null
export function originalOf(ctx, org, year) {
  if (org.code === '818') {
    const latest = new Map();
    for (const f of listCollectWorkbooks(ctx, { orgId: org.id })) if (!latest.has(f.filename)) latest.set(f.filename, f);
    const files = [...latest.values()].map((f) => ({ ...f, year: Number(/(20\d\d)/.exec(f.filename)?.[1]) || null })).filter((f) => f.year && f.year <= year);
    if (!files.length) return null;
    const y = Math.max(...files.map((f) => f.year));
    return { mode: 'collect', year: y, files: files.filter((f) => f.year === y).sort((a, b) => a.filename.localeCompare(b.filename)) };
  }
  const list = q.all("SELECT id, filename, storage_key, uploaded_at FROM evidence_files WHERE org_id = ? AND filename LIKE '%.xlsx' ORDER BY uploaded_at DESC", org.id)
    .filter((f) => NAME_RE.test(f.filename) && Number(NAME_RE.exec(f.filename)[1]) === year);
  if (!list.length) return null;
  const rows = q.get('SELECT COUNT(*) c FROM ghg_sheet_rows WHERE org_id = ? AND year = ?', org.id, year).c;
  const keyed = q.get("SELECT COUNT(*) c FROM observations WHERE org_id = ? AND source_record_key LIKE ?", org.id, `wb${org.code}-${year}:%`).c;
  const mode = rows ? 'rows' : keyed ? 'keyed' : org.code === '803' ? 'match803' : null;
  return mode ? { mode, year, files: [fullest(list)] } : null;
}

// 一本活頁簿的改寫清單。put 只收「跟原檔不同」的格
class Patch {
  constructor(buf) { this.buf = buf; this.sheets = readWorkbook(buf).sheets; this.map = new Map(); this.changes = []; this.notes = []; }
  has(s) { return this.sheets.has(s); }
  get(s, ref) { return this.map.get(s)?.get(ref)?.v ?? this.sheets.get(s)?.cells.get(ref); }
  formula(s, ref) { return this.sheets.get(s)?.formulas.has ? this.sheets.get(s).formulas.has(ref) : false; }
  put(s, ref, v, why, like) {
    if (this.formula(s, ref)) return false;
    const old = this.sheets.get(s).cells.get(ref);
    if (typeof v === 'number' ? n(old) !== null && same(n(old), v, 1e-6) : String(old ?? '') === String(v ?? '')) return true;
    if (!this.map.has(s)) this.map.set(s, new Map());
    this.map.get(s).set(ref, { v, like });
    if (why) this.changes.push({ sheet: s, ref, from: old ?? '', to: v, why });
    return true;
  }
  note(sheet, text) { this.notes.push({ sheet, text }); }
  build() { return this.map.size ? patchWorkbook(this.buf, this.map).buffer : this.buf; }
}

const liveObs = (orgId, year) => q.all(`SELECT o.*, a.name AS asset_name, a.attrs AS asset_attrs, i.code AS item_code, m.name AS metric_name, m.semantics FROM observations o
  JOIN assets a ON a.id = o.asset_id LEFT JOIN inventory_items i ON i.id = a.item_id JOIN metrics m ON m.code = o.metric_code
  WHERE o.org_id = ? AND a.status <> 'archived' AND o.quality_status <> 'superseded' AND substr(o.period_start, 1, 4) = ? ORDER BY o.period_start`, orgId, String(year));

// ── 802、804、814：來源鍵帶頁籤與列號 ──
// [頁籤, 欄, 方式, 指標]：delta＝把差額加到該格；scale＝依比例調整（支數、瓶數 × 單位含量由原檔公式算）
const KEYED = {
  804: [[/^3\. 逐筆/, 'I', 'scale']],
  802: [[/^1\./, 'F', 'delta'], [/^2\./, 'E', 'delta'], [/^[56]\./, 'F', 'delta'], [/^27_/, 'F', 'scale'], [/^14\./, 'E', 'delta'], [/^1[235678]\./, 'F', 'delta'],
    [/^(19|20|21)\./, 'C', 'scale'], [/^25\./, 'H', 'delta'], [/^25\./, 'F', 'scale'], [/^26-/, 'E', 'delta']],
  814: [[/^1\./, 'F', 'scale'], [/^2\. 緊/, 'E', 'delta'], [/^[23]\. 公/, 'F', 'delta'], [/^5-1\./, 'E', 'scale', 'staff_hours'], [/^5-1\./, 'C', 'delta', 'staff_count'], [/^5-2\./, 'E', 'delta'],
    [/^5-4\./, 'C', 'delta'], [/^5-5\./, 'F', 'delta'], [/^6-7\./, 'F', 'delta'], [/^6-/, 'G', 'scale'], [/^8\./, 'C', 'scale'], [/^10\./, 'D', 'scale'], [/^12-/, 'F', 'delta']],
};
function applyKeyed(p, org, year) {
  const prefix = `wb${org.code}-${year}:`;
  for (const o of liveObs(org.id, year)) {
    const key = o.source_record_key || '';
    const m = key.startsWith(prefix) && /^(.*)!(\d+):[a-z0-9_]+$/.exec(key.slice(prefix.length));
    if (!m) { if (o.semantics !== 'cost') p.note('', `${o.asset_name}｜${o.metric_name}｜${o.period_start}～${exclusiveEndToInclusive(o.period_end)}：${r6(o.value_std)} ${o.std_unit}（平台另外登錄，原檔沒有這一列）`); continue; }
    if (o.version <= 1) continue;
    const first = q.get('SELECT value_std FROM observations WHERE asset_id = ? AND metric_code = ? AND source_id = ? AND source_record_key = ? ORDER BY version LIMIT 1', o.asset_id, o.metric_code, o.source_id, key);
    if (!first || o.value_std === null || same(first.value_std, o.value_std, 1e-6)) continue;
    const [sheet, row] = [m[1], m[2]]; let ok = false;
    for (const [re, col, how, metric] of KEYED[org.code] || []) {
      if (!re.test(sheet) || (metric && metric !== o.metric_code) || !p.has(sheet)) continue;
      const old = n(p.get(sheet, `${col}${row}`)); if (old === null || (how === 'scale' && !first.value_std)) continue;
      const v = r6(how === 'delta' ? old + (o.value_std - first.value_std) : old * (o.value_std / first.value_std));
      if (p.put(sheet, `${col}${row}`, v, `${o.asset_name} 平台值 ${r6(first.value_std)} → ${r6(o.value_std)} ${o.std_unit}`)) { ok = true; break; }
    }
    if (!ok) p.note(sheet, `第 ${row} 列 ${o.asset_name}｜${o.metric_name}：平台已改為 ${r6(o.value_std)} ${o.std_unit}（原檔 ${r6(first.value_std)}），該格是公式或多格合計，請人工調整`);
  }
  if (org.code === '804') sumLedger(p);
}

// ── 804：盤查清冊（逐筆表 → 排放量表 → 彙整報表）──
// 「4. 溫室氣體排放量」的活動數據欄是固定值，不是公式；逐筆表改過就要跟著重加，後面各頁的公式才會對
const LEDGER = '3. 逐筆溫室氣體排放量'; const EMIT = '4. 溫室氣體排放量'; const QUALITY = '(1) 數據品質管理';
function sumLedger(p) {
  if (!p.map.has(LEDGER) || !p.has(EMIT)) return;
  const sums = new Map(); const key = (c) => `${c.A}|${c.B}|${c.C}`;
  for (const { row, c } of rowsOf(p.sheets.get(LEDGER))) if (row > 2) sums.set(key(c), (sums.get(key(c)) || 0) + (n(p.get(LEDGER, `I${row}`)) || 0));
  for (const { row, c } of rowsOf(p.sheets.get(EMIT))) if (row > 2 && sums.has(key(c))) p.put(EMIT, `H${row}`, r6(sums.get(key(c))), `${c.B} 逐筆合計`);
}
// 原檔「(1) 數據品質管理」的排放量欄引用到錯的列，其中一格已是 #REF!，整頁算不出來 → 改用活動項目＋排放源對應（跟 5.1 同一種公式）
function repairQuality(buf, changes) {
  const { files, sheets } = readWorkbook(buf); const sh = sheets.get(QUALITY); const src = sheets.get(EMIT);
  if (!sh || !src || !files.get(sh.path).toString('utf8').includes('#REF!</f>')) return buf;
  const val = new Map(rowsOf(src).map(({ c }) => [`${c.A}|${c.B}|${c.C}`, n(c.AL) || 0]));
  let xml = files.get(sh.path).toString('utf8'); const rows = rowsOf(sh).filter(({ row, c }) => row > 2 && c.A && c.B && c.C);
  const T = `'${EMIT}'!`;
  for (const { row, c } of rows) {
    xml = xml.replace(new RegExp(`<c r="D${row}"([^>]*)>[\\s\\S]*?</c>`), (_, a) => `<c r="D${row}"${a.replace(/\s*t="[^"]*"/, '')}><f>SUMIFS(${T}AL:AL,${T}A:A,A${row},${T}B:B,B${row},${T}C:C,C${row})</f><v>${val.get(`${c.A}|${c.B}|${c.C}`) || 0}</v></c>`);
    xml = xml.replace(new RegExp(`(<c r="I${row}"[^>]*?) t="e"([^>]*>[\\s\\S]*?)<v>#REF!</v>`), '$1 t="str"$2<v></v>');
  }
  const out = new Map(files); out.set(sh.path, Buffer.from(xml, 'utf8'));
  changes.push({ sheet: QUALITY, ref: `D${rows[0].row}:D${rows.at(-1).row}`, from: '#REF!、引用錯列', to: '依活動項目＋排放源對應', why: '原檔公式壞掉，改用與「5.1. 彙整報表」相同的對應方式' });
  return recalc(zip(out));
}
// 原檔存檔時留著篩選條件會把大部分的列藏起來（804 只剩 1 列看得到）；匯出要核對，篩選清掉、列全部顯示，篩選按鈕保留
function clearFilters(buf) {
  const F = unzip(buf); let hit = false;
  for (const [k, v] of F) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(k)) continue;
    const x = v.toString('utf8'); const m = /<autoFilter\b[^>]*\bref="[A-Z]+(\d+):[A-Z]+(\d+)"[^>]*>[\s\S]*?<\/autoFilter>/.exec(x);
    if (!m || !m[0].includes('<filterColumn')) continue;
    hit = true;
    const y = x.replace(m[0], `${/^<autoFilter\b[^>]*/.exec(m[0])[0]}/>`)
      .replace(/<row\b[^>]*>/g, (t) => { const r = Number(/\br="(\d+)"/.exec(t)?.[1]); return r > Number(m[1]) && r <= Number(m[2]) ? t.replace(/\s+hidden="1"/, '') : t; });
    F.set(k, Buffer.from(y, 'utf8'));
  }
  return hit ? zip(F) : buf;
}

// ── 803（2023）：線上編修過的列寫回 ──
function applyRows(p, org, year) {
  const keys = new Set();
  for (const r of q.all("SELECT * FROM ghg_sheet_rows WHERE org_id = ? AND year = ? AND part <> 'total'", org.id, year)) {
    for (const id of j(r.observation_ids, [])) { const o = q.get('SELECT source_id, source_record_key FROM observations WHERE id = ?', id); if (o) keys.add(`${o.source_id}|${o.source_record_key}`); }
    if (!p.has(r.sheet) || (!r.updated_at && !r.deleted_at && r.evidence_id)) continue;
    for (const [col, v] of Object.entries(j(r.cells, {}))) {
      if (!/^[A-Z]+$/.test(col)) continue;
      const val = r.deleted_at ? '' : n(v) !== null ? n(v) : v;
      p.put(r.sheet, `${col}${r.row_no}`, val, r.deleted_at ? '平台已刪除這一列' : '平台線上修改', `${col}${Math.max(2, r.row_no - 1)}`);
    }
  }
  for (const o of liveObs(org.id, year)) if (!keys.has(`${o.source_id}|${o.source_record_key}`) && !/^ghgwb:/.test(o.source_record_key || '') && o.semantics !== 'cost' && !['ELE-SUB'].includes(o.item_code))
    p.note('', `${o.asset_name}｜${o.metric_name}｜${o.period_start}～${exclusiveEndToInclusive(o.period_end)}：${r6(o.value_std)} ${o.std_unit}（平台另外登錄，原檔沒有這一列）`);
}

// ── 803（2026 起）：依電號、水號、車號＋月份比對 ──
const rowsOf = (sh) => { const m = new Map(); for (const [ref, v] of sh.cells) { const { col, row } = parseRef(ref); if (!m.has(row)) m.set(row, {}); m.get(row)[toRef(col, 1).replace(/\d+$/, '')] = v; } return [...m].sort((a, b) => a[0] - b[0]).map(([row, c]) => ({ row, c })); };
function apply803(p, org, year) {
  const obs = liveObs(org.id, year); const used = new Set(); const roc = year - 1911;
  // 跨年度帳單（前一年底開始）也在原檔裡
  const all = q.all("SELECT o.* FROM observations o WHERE o.org_id = ? AND o.quality_status <> 'superseded' AND o.period_start >= ? AND o.period_start < ?", org.id, `${year - 1}-10-01`, `${year + 1}-01-01`);
  const byKey = (re) => all.filter((o) => re.test(o.source_record_key || ''));
  const sum = (l) => l.reduce((t, o) => t + (o.value_std || 0), 0);
  const use = (l) => l.forEach((o) => used.add(o.id));
  const find = (re) => [...p.sheets.keys()].find((k) => re.test(k));
  const lastMonth = (o) => Number(exclusiveEndToInclusive(o.period_end).slice(5, 7));

  // 用電量：原檔以「收據月份」排，收據月份＝用電期間迄日的次月；院外扣除列依計價期間迄日的月份
  const E = find(/^類別2\(用電量\)/);
  if (E) {
    let sec = 0;
    for (const { row, c } of rowsOf(p.sheets.get(E))) {
      if (/^收據月份/.test(c.A || '')) { sec++; continue; }
      const m = new RegExp(`^${roc}/(\\d{2})月`).exec(c.A || ''); if (!m || sec > 3) continue; const mm = Number(m[1]);
      const acct = { 1: '07632561017', 2: '07632561039' }[sec];
      const l = acct ? byKey(new RegExp(`^bill:${acct}:\\d{4}-\\d{2}-\\d{2}$`)).filter((o) => o.period_end.slice(0, 7) === `${year}-${String(mm).padStart(2, '0')}`) : byKey(/^tenant:/).filter((o) => o.metric_code === 'elec_metered_kwh' && o.period_end.startsWith(String(year)) && lastMonth(o) === mm);
      if (!l.length) continue;
      use(l); p.put(E, `I${row}`, r6(sum(l)), `${sec === 3 ? '外包廠商用電' : `電號-${sec}`} ${mm} 月`);
    }
  }
  // 自來水：依水號段落＋用水期間起日
  const W = find(/^類別4自來水/);
  if (W) {
    let acct = null;
    for (const { row, c } of rowsOf(p.sheets.get(W))) {
      const a = /^水號：(\S+)/.exec(c.A || ''); if (a) { acct = a[1]; continue; }
      if (!acct || !/^\d+月$/.test(c.A || '') || n(c.B) === null) continue;
      const start = fromSerial(c.B);
      const l = byKey(/^\d/.test(acct) ? new RegExp(`^bill:${acct}:\\d{4}-\\d{2}-\\d{2}$`) : /^tenantwater:/).filter((o) => o.period_start === start);
      if (!l.length) continue;
      use(l); p.put(W, `D${row}`, r6(sum(l)), `${acct} ${start} 起`);
    }
  }
  // 廢棄物（噸）
  const G = find(/廢棄物/);
  if (G) for (const { row, c } of rowsOf(p.sheets.get(G))) {
    const m = new RegExp(`^${roc}/(\\d{2})$`).exec(c.B || ''); if (!m) continue;
    const kind = /再利用/.test(c.A) ? 'recycled' : /生物醫療/.test(c.A) ? 'hazardous' : /一般/.test(c.A) ? 'general' : null; if (!kind) continue;
    const l = byKey(new RegExp(`^waste:${kind}:${year}-${m[1]}$`)); if (!l.length) continue;
    use(l); p.put(G, `C${row}`, r6(sum(l) / 1000), `${c.A.split('-')[0]} ${m[1]} 月`);
  }
  // 鋼瓶、七氟醚：支數（瓶數）
  const P = find(/^類別1\(製程/);
  if (P) for (const { row, c } of rowsOf(p.sheets.get(P))) {
    if (/^CO2鋼瓶|^混和氣體/.test(c.H || '') && c.F === `${roc}年`) {
      const k = /^混和/.test(c.H) ? '混合氣6000L' : /^(\d+L)/.exec(c.I || '')?.[1]; const unit = n(c.N); if (!k || !unit) continue;
      const l = byKey(new RegExp(`^co2cyl:${k}:`)); if (!l.length) continue;
      use(l); p.put(P, `O${row}`, r6(sum(l) / unit), `${c.H} ${k} 全年支數`);
    } else if (c.H === '七氟醚') {
      const m = new RegExp(`^${roc}/(\\d+)月`).exec(c.F || ''); if (!m) continue;
      const l = byKey(new RegExp(`^sevo:${year}-${m[1].padStart(2, '0')}$`)); if (!l.length) continue;
      use(l); p.put(P, `O${row}`, round(sum(l) / (n(c.Q) || 1.52) / 0.25, 2), `七氟醚 ${m[1]} 月瓶數`);
    }
  }
  // 滅火器：只有換過藥劑的那一列
  const F = find(/滅火器/);
  if (F) {
    const l = byKey(/^fireext:5P:/); const hit = rowsOf(p.sheets.get(F)).find(({ c }) => /^5型二氧化碳/.test(c.D || '') && n(c.F));
    if (l.length && hit) { use(l); p.put(F, `I${hit.row}`, r6(sum(l) / n(hit.c.F)), '5 型 CO₂ 滅火器更換瓶數'); }
  }
  // 逐張單據的清單（車輛、發電機）：同組同期合計跟平台一致就不動；不一致時能認出是哪一列就改那一列，認不出就補一列差額
  const ledger = (sheet, { rows, val, key, want, lastRow, tmpl }) => {
    const groups = new Map(); for (const r of rows) { const k = key(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const free = []; const full = new Set(rowsOf(p.sheets.get(sheet)).filter(({ c }) => c[tmpl.date] || c[val]).map((r) => r.row));
    for (let r = 2; r <= lastRow; r++) if (!full.has(r) && r > Math.max(...rows.map((x) => x.row))) free.push(r);
    for (const [k, w] of want) {
      const rs = groups.get(k) || []; const now = rs.reduce((t, r) => t + (n(r.c[val]) || 0), 0); const diff = r6(w.value - now);
      if (same(diff, 0)) continue;
      const typo = rs.find((r) => tmpl.money && n(r.c[tmpl.money]) === n(r.c[val]) && n(r.c[val]) + diff > 0);
      const one = typo || (rs.length === 1 && w.value > 0 ? rs[0] : null);
      if (one) { p.put(sheet, `${val}${one.row}`, r6(n(one.c[val]) + diff), `${w.label}：依平台收據校正`); continue; }
      const r = free.shift(); const src = rs[0] || w.like; if (!r || !src) { p.note(sheet, `${w.label}：平台 ${w.value}，原檔合計 ${r6(now)}，原檔沒有空白列可補`); continue; }
      for (const col of tmpl.copy) if (src.c[col] !== undefined) p.put(sheet, `${col}${r}`, src.c[col], null, `${col}${src.row}`);
      for (const [col, v] of Object.entries(w.set || {})) p.put(sheet, `${col}${r}`, v, null, `${col}${src.row}`);
      p.put(sheet, `${tmpl.date}${r}`, serial(w.date), null, `${tmpl.date}${src.row}`);
      p.put(sheet, `${val}${r}`, diff, `${w.label}：補差額（平台 ${w.value}，原檔合計 ${r6(now)}）`, `${val}${src.row}`);
      p.put(sheet, `${tmpl.memo}${r}`, '平台依收據校正差額', null, `${tmpl.memo}${src.row}`);
    }
  };
  const V = find(/^類別1\(移動/);
  if (V) {
    const rows = rowsOf(p.sheets.get(V)).filter(({ c }) => c.F === '油料' && c.I && n(c.J) !== null && n(c.M) !== null);
    const month = (r) => fromSerial(r.c.J).slice(0, 7);
    const l = byKey(/^rcpt:[^:]+:[a-z]+:\d{4}-\d{2}$/).filter((o) => o.period_start.startsWith(String(year)));
    use(l);
    const known = new Set(l.map((o) => o.source_record_key.split(':')[1]));
    const pf = new Map(l.map((o) => { const [, plate, , ym] = o.source_record_key.split(':'); return [`${plate}|${ym}`, o]; }));
    // 車號打錯：平台沒有的車號，而另一台同月剛好少了同樣的量
    for (const r of rows) if (!known.has(r.c.I)) {
      const to = [...pf].find(([k, o]) => k.endsWith(month(r)) && same(o.value_std - rows.filter((x) => `${x.c.I}|${month(x)}` === k).reduce((t, x) => t + n(x.c.M), 0), n(r.c.M)));
      if (to) { const plate = to[0].split('|')[0]; p.put(V, `I${r.row}`, plate, `車號更正 ${r.c.I} → ${plate}`); r.c.I = plate; } else p.note(V, `第 ${r.row} 列車號 ${r.c.I} 不在平台車輛清單`);
    }
    const want = new Map([...pf].map(([k, o]) => { const [plate, ym] = k.split('|'); return [k, { value: r6(o.value_std), label: `${plate} ${Number(ym.slice(5))} 月`, date: `${ym}-01`, like: rows.find((x) => x.c.I === plate) }]; }));
    ledger(V, { rows, val: 'M', key: (r) => `${r.c.I}|${month(r)}`, want, lastRow: 934, tmpl: { date: 'J', money: 'L', memo: 'P', copy: ['F', 'G', 'H', 'I', 'K', 'N', 'O'] } });
    use(byKey(/^urea:/));
    const urea = rowsOf(p.sheets.get(V)).filter(({ c }) => c.F === '尿素').length; const pu = byKey(new RegExp(`^urea:.*:${year}-`)).length;
    if (urea !== pu) p.note(V, `車用尿素：平台 ${pu} 筆，原檔 ${urea} 筆`);
  }
  const S = find(/^類別1\(固定/);
  if (S) {
    const rows = rowsOf(p.sheets.get(S)).filter(({ c }) => /發電機/.test(c.J || '') && n(c.N) !== null && n(c.O) !== null);
    const l = byKey(new RegExp(`^genoil:總院:${year}-\\d{2}-\\d{2}$`)); use(l); use(byKey(/^genoil:總院:\d{4}:consumption$/));
    const want = new Map(l.map((o) => [o.period_start, { value: r6(o.value_std), label: `發電機購油 ${o.period_start}`, date: o.period_start, like: rows[0] }]));
    if (rows.length) ledger(S, { rows, val: 'O', key: (r) => fromSerial(r.c.N), want, lastRow: 17, tmpl: { date: 'N', memo: 'R', copy: ['G', 'H', 'I', 'J', 'K', 'L', 'M', 'P', 'Q'] } });
  }
  // 化糞池：標的上有逐單位人時清冊（attrs.workHours）就逐列寫回，再比對合計
  const T = find(/化糞池/);
  if (T) {
    const wh = q.all("SELECT a.attrs FROM assets a JOIN inventory_items i ON i.id = a.item_id WHERE a.org_id = ? AND i.code = 'ACT-STAFF' AND a.status <> 'archived'", org.id).map((a) => j(a.attrs, {}).workHours).find((x) => x?.year === year);
    if (wh) applyWorkHours(p, T, wh.rows);
    const rs = rowsOf(p.sheets.get(T)).filter(({ row, c }) => row >= 5 && row <= 26 && c.B && (n(c.O) !== null || p.formula(T, `O${row}`))).map((x) => ({ ...x, c: { ...x.c, O: wh ? hoursAt(p, T, x.row) : x.c.O } }));
    const part = (re, neg) => rs.filter(({ c }) => re.test(c.B) !== !!neg).reduce((t, { c }) => t + n(c.O), 0);
    const st = byKey(/^septic:staff_hours:/); const ip = byKey(/^septic:inpatient_days:/); use(st); use(ip);
    if (st.length && !same(sum(st), part(/就醫|住院/, true), 1)) p.note(T, `員工與常駐人時：平台 ${sum(st)}，原檔 ${part(/就醫|住院/, true)}`);
    if (ip.length && !same(sum(ip) * 24, part(/住院/), 24)) p.note(T, `住院人時：平台 ${sum(ip) * 24}，原檔 ${part(/住院/)}`);
  }
  // 冷媒：設備清冊與原檔的新購填充量合計比對
  const R = find(/^類別1\(逸散-冷/);
  if (R) {
    const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    appendRefrigerants(p, R, refrigerantRows(org, year), norm);
    const wb = new Map(); for (const { row, c } of rowsOf({ cells: new Map([...p.sheets.get(R).cells, ...[...(p.map.get(R) || [])].map(([k, x]) => [k, x.v])]) })) if (row >= 4 && c.L) wb.set(norm(c.L), (wb.get(norm(c.L)) || 0) + (n(c.S) || 0) + (n(c.T) || 0) * (n(c.U) || 0));
    const pf = new Map();
    for (const a of q.all("SELECT a.attrs FROM assets a JOIN inventory_items i ON i.id = a.item_id WHERE a.org_id = ? AND i.code = 'GAS-REF' AND a.status <> 'archived'", org.id)) {
      const ro = rosterFor(j(a.attrs, {}), year); if (ro?.year !== year) continue;
      for (const x of ro.rows) pf.set(norm(x.冷媒), (pf.get(norm(x.冷媒)) || 0) + (n(x['初始量(kg)']) || 0) * (n(x.數量) ?? 1));
    }
    for (const k of new Set([...wb.keys(), ...pf.keys()])) if ((wb.get(k) || pf.get(k)) && !same(wb.get(k), pf.get(k), 0.02)) p.note(R, `冷媒 ${k}：平台清冊合計 ${round(pf.get(k) || 0, 3)} kg，原檔新購填充量合計 ${round(wb.get(k) || 0, 3)} kg`);
  }
  for (const o of obs) {
    if (used.has(o.id) || o.semantics === 'cost' || o.item_code === 'ELE-SUB' || /^elec_(contract|peak|power)|meter_reading|^beds$/.test(o.metric_code) || /水表/.test(o.asset_name)) continue;
    p.note('', `${o.asset_name}｜${o.metric_name}｜${o.period_start}～${exclusiveEndToInclusive(o.period_end)}：${r6(o.value_std)} ${o.std_unit}（原檔沒有對應的列）`);
  }
}

// 803 化糞池調查表逐單位人時：兩個期間區塊都寫；原檔有、清冊沒有的單位，上班天數歸零
const HOURS = { 天數: 'E', 早班: 'G', 午班: 'H', 小夜: 'I', 晚班: 'J', 早班時數: 'K', 午班時數: 'L', 小夜時數: 'M', 晚班時數: 'N' };
const hoursAt = (p, T, r) => { const g = (c) => n(p.get(T, `${c}${r}`)) || 0; return p.formula(T, `O${r}`) ? (g('G') * g('K') + g('H') * g('L') + g('I') * g('M') + g('J') * g('N')) * g('E') : g('O'); };
function applyWorkHours(p, T, rows) {
  const id = (unit, memo) => `${/全家|便利商店/.test(unit) ? '便利商店' : String(unit).trim()}|${String(memo || '').trim()}`;
  const want = new Map(rows.map((x) => [id(x.單位, x.備註), x])); let block = 0; const seen = new Set();
  for (const { row, c } of rowsOf(p.sheets.get(T))) {
    if (c.B === '據點名稱') { block++; continue; }
    if (!block || !c.B || (n(c.O) === null && !p.formula(T, `O${row}`))) continue;
    const k = id(c.B, c.C); const w = want.get(k); const why = `化糞池人時 ${c.B}${c.C ? `（${c.C}）` : ''}`;
    if (!w) { if (p.formula(T, `O${row}`)) p.put(T, `E${row}`, 0, `${why}：本版調查表已無此列`); continue; }
    seen.add(k);
    if (block === 1 && w.單位 !== c.B) p.put(T, `B${row}`, w.單位, why);
    if (!p.formula(T, `O${row}`)) { p.put(T, `O${row}`, w.人時, why); continue; }
    for (const [f, col] of Object.entries(HOURS)) if ((n(c[col]) || 0) !== (w[f] || 0)) p.put(T, `${col}${row}`, w[f] || 0, why);
  }
  for (const [k, w] of want) if (!seen.has(k)) p.note(T, `${w.單位}${w.備註 ? `（${w.備註}）` : ''} ${w.人時} 人時：原檔沒有對應的列`);
}
// 803 冷媒：設備清冊有、原檔沒有的型號，接在清單後面的空白列；彙整表沒有列的冷媒種類另外註明
function appendRefrigerants(p, R, roster, norm) {
  const rows = rowsOf(p.sheets.get(R)).filter(({ row, c }) => row >= 4 && c.L); if (!rows.length) return;
  const models = rows.map(({ c }) => norm(c.K)).filter(Boolean); const like = rows.at(-1).row; let r = like;
  const kinds = new Set([...p.sheets.get(R).cells].filter(([k]) => /^AE\d+$/.test(k)).map(([, v]) => norm(v)));
  for (const x of roster) {
    const model = norm(x.型號); if (!model || !x.冷媒 || n(x['初始量(kg)']) === null || models.some((m) => model.includes(m))) continue;
    r++; const kg = n(x['初始量(kg)']); const qty = n(x.數量) ?? 1; const why = `新增設備 ${x.設備} ${x.型號}`;
    if (!p.formula(R, `AA${r}`)) { p.note(R, `${why}：原檔沒有空白列可補`); r--; continue; }
    const [brand, ...rest] = String(x.型號).split(' ');
    for (const [col, v] of Object.entries({ F: x.部門, G: x.位置, H: x.設備, I: x.逸散類型, J: rest.length ? brand : null, K: rest.join(' ') || brand, L: x.冷媒, M: kg, N: qty, T: kg, U: qty, V: '設備銘牌', W: x.位置, Z: x.新購或既有 }))
      if (v !== null && v !== undefined && v !== '') p.put(R, `${col}${r}`, v, col === 'T' ? why : null, `${col}${like}`);
    if (!kinds.has(norm(x.冷媒))) p.note(R, `${x.冷媒} ${round(kg * qty, 3)} kg（${x.設備}）：已列入設備清單，但原檔的冷媒彙整表與盤查清冊沒有 ${x.冷媒} 這一列，未計入排放量合計`);
  }
}

// 在第 at 列後面插入 k 列（樣式與公式比照第 at 列，值清空）；下方各列、公式、合併儲存格、下拉選單一起往下移，
// 以第 at 列為迄列的範圍（合計、SUMIF、共用公式）自動延伸到新列。只處理公式都指向本頁的工作表（圖片須先拿掉）
export function insertRowsAfter(buf, sheetName, at, k) {
  const F = unzip(buf); const path = readWorkbook(buf).sheets.get(sheetName).path; let x = F.get(path).toString('utf8');
  const mv = (r) => (r > at ? r + k : r);
  const refs = (t) => t.split(/("[^"]*")/).map((part, i) => (i % 2 ? part : part
    .replace(/(?<![A-Za-z0-9_!.])(\$?[A-Z]{1,3}\$?)(\d+)(?::(\$?[A-Z]{1,3}\$?)(\d+))?(?![A-Za-z0-9_(])/g, (_, c1, r1, c2, r2) => {
      if (c2 === undefined) return `${c1}${mv(Number(r1))}`;
      const a = Number(r1); const b = Number(r2); return `${c1}${mv(a)}:${c2}${b === at && a < at ? at + k : mv(b)}`;
    }))).join('');
  const [head, rest] = [x.slice(0, x.indexOf('<sheetData>') + 11), x.slice(x.indexOf('<sheetData>') + 11)];
  const data = rest.slice(0, rest.indexOf('</sheetData>')); let tail = rest.slice(rest.indexOf('</sheetData>'));
  const fx = (t) => t.replace(/<f\b([^>]*)>([^<]*)<\/f>/g, (_, a, f) => `<f${a.replace(/\bref="([^"]*)"/, (__, r) => `ref="${refs(r)}"`)}>${refs(f)}</f>`);
  let out = '';
  for (const m of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(/\br="(\d+)"/.exec(m[1])[1]);
    const make = (to, body) => `<row${m[1].replace(/\br="\d+"/, `r="${to}"`)}>${body.replace(/(<c\b[^>]*?\br="[A-Z]+)\d+"/g, `$1${to}"`)}</row>`;
    out += make(mv(r), fx(m[2] || ''));
    if (r === at) for (let i = 1; i <= k; i++) {
      out += make(at + i, (m[2] || '').replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (c, a, body) => (/<f\b[^>]*t="shared"/.test(body || '') && !/<f\b[^>]*ref=/.test(body) ? c.replace(/<v>[\s\S]*?<\/v>/, '') : `<c${a.replace(/\s*\bt="[^"]*"/, '')}/>`)));
    }
  }
  tail = tail.replace(/<mergeCell ref="([^"]*)"/g, (_, r) => `<mergeCell ref="${refs(r)}"`)
    .replace(/\bsqref="([^"]*)"/g, (_, l) => `sqref="${l.split(' ').flatMap((r) => { const m = /^([A-Z]+)(\d+)$/.exec(r); return m && Number(m[2]) === at ? [r, ...Array.from({ length: k }, (__, i) => `${m[1]}${at + i + 1}`)] : [refs(r)]; }).join(' ')}"`)
    .replace(/<(formula[12]?)>([^<]*)<\/\1>/g, (_, t, f) => `<${t}>${refs(f)}</${t}>`);
  F.set(path, Buffer.from(head + out + tail, 'utf8'));
  return zip(F);
}
// 新年度清冊比原檔多出來的設備：先在「冷媒」頁設備清單後面插列
function growRefrigerant(buf, org, year) {
  const sh = readWorkbook(buf).sheets.get('冷媒'); if (!sh) return buf;
  const have = new Set(); let last = 0;
  for (let r = 4; r < 300; r++) if (sh.cells.get(`B${r}`) && /^R-/.test(sh.cells.get(`F${r}`) || '')) { have.add(String(sh.cells.get(`B${r}`))); last = r; }
  const add = refrigerantRows(org, year).filter((x) => !have.has(String(x.項次))).map((x) => Number(x.項次)).sort((a, b) => a - b);
  if (!add.length || !last) return buf;
  let out = insertRowsAfter(buf, '冷媒', last, add.length);
  out = patchWorkbook(out, new Map([['冷媒', new Map(add.map((no, i) => [`B${last + 1 + i}`, no]))]])).buffer;
  return out;
}
function refrigerantRows(org, year) {
  return q.all("SELECT a.attrs FROM assets a JOIN inventory_items i ON i.id = a.item_id WHERE a.org_id = ? AND i.code = 'GAS-REF' AND a.status <> 'archived'", org.id)
    .map((a) => rosterFor(j(a.attrs, {}), year)).filter((ro) => ro?.year === year).flatMap((ro) => ro.rows);
}

// ── 818 收集表換年度：年度字樣換成當年，前一年的資料格清空後填當年平台值 ──
function applyCollectYear(p, org, tplYear, year, used) {
  const from = tplYear - 1911; const to = year - 1911;
  for (const [name, sh] of p.sheets) for (const [ref, v] of sh.cells) {
    if (/^(【佐證附件】|附件\S*\d+-?\d* |佐證照片：)/.test(v) && !p.formula(name, ref) && name !== '填表說明') { p.put(name, ref, ''); continue; }   // 前一年的附件標題
    if (n(v) !== null || p.formula(name, ref) || !/\d{3}年|20\d\d年/.test(v)) continue;
    const { col, row } = parseRef(ref); if (!(row <= 9 || col === 1) || /預填資料來源/.test(v)) continue;
    p.put(name, ref, String(v).replaceAll(`${from}年`, `${to}年`).replaceAll(`${tplYear}年`, `${year}年`));
  }
  const obs = q.all("SELECT o.*, a.name AS asset_name, i.code AS item_code, m.name AS metric_name, m.semantics FROM observations o JOIN assets a ON a.id = o.asset_id LEFT JOIN inventory_items i ON i.id = a.item_id JOIN metrics m ON m.code = o.metric_code WHERE o.org_id = ? AND a.status <> 'archived' AND o.quality_status <> 'superseded' AND o.period_start < ? AND o.period_end > ? AND o.value_std IS NOT NULL",
    org.id, `${year + 1}-01-01`, `${year}-01-01`);
  const months = (l) => { const m = Array(13).fill(null); for (const o of l) { used.add(o.id); for (const x of allocateMonthly(o.period_start, o.period_end, o.value_std)) { const s = x.start || x.month || x.period_start; if (String(s).startsWith(String(year))) { const k = Number(String(s).slice(5, 7)); m[k] = (m[k] || 0) + x.value; } } } return m; };
  const fill = (sheet, col, r0, l, scale = 1) => { const m = months(l); for (let k = 1; k <= 12; k++) p.put(sheet, `${col}${r0 + k - 1}`, m[k] === null ? '' : round(m[k] * scale, 4)); };
  const clear = (sheet, cols, a, b) => { for (const c of cols) for (let r = a; r <= b; r++) if (p.get(sheet, `${c}${r}`) !== undefined) p.put(sheet, `${c}${r}`, ''); };
  const pick = (metric, re) => obs.filter((o) => o.metric_code === metric && re.test(o.source_record_key || ''));

  if (p.has('用電量')) {
    clear('用電量', ['H'], 8, 19); p.put('用電量', 'G22', '');
    fill('用電量', 'B', 8, pick('elec_purchased_kwh', /^bill:167112/)); fill('用電量', 'C', 8, pick('elec_purchased_kwh', /^bill:16733530/)); fill('用電量', 'D', 8, pick('elec_purchased_kwh', /^bill:16733531/));
    const o47 = pick('elec_purchased_kwh', /^bill:16712250103/);
    if (o47.length) { p.put('用電量', 'E4', '日間病房'); p.put('用電量', 'E5', '臺北市北投區新民路47號'); p.put('用電量', 'E6', '16-71-2250-10-3'); fill('用電量', 'E', 8, o47); }
  }
  if (p.has('用水量')) {
    clear('用水量', ['H'], 7, 18);
    fill('用水量', 'B', 7, pick('water_withdrawal_m3', /^bill:W-23-/)); p.put('用水量', 'B5', 'W-23-000448-0');
    fill('用水量', 'D', 7, pick('water_withdrawal_m3', /^bill:W-18-(010733|01124[345])/)); fill('用水量', 'E', 7, pick('water_withdrawal_m3', /^bill:W-18-(010735|011246)/)); fill('用水量', 'F', 7, pick('water_withdrawal_m3', /^bill:W-17-/));
  }
  if (p.has('廢棄物')) for (const [col, metric] of [['B', 'waste_general_kg'], ['C', 'waste_hazardous_kg'], ['E', 'waste_recycled_kg']]) fill('廢棄物', col, 5, pick(metric, /^waste:/), 0.001);
  const V = '公務車汽柴油';
  if (p.has(V)) {
    const cols = 'EFGHIJKLMNOP'.split(''); clear(V, cols, 5, 17); clear(V, ['H'], 22, 23); clear(V, ['B', 'D', 'T'], 16, 17);
    const row = new Map(); for (let r = 5; r <= 17; r++) row.set(p.get(V, `B${r}`), r);
    for (const o of obs.filter((x) => /^rcpt:/.test(x.source_record_key || ''))) { const [, plate, , ym] = o.source_record_key.split(':'); const r = row.get(plate); if (!r || !ym.startsWith(String(year))) continue; used.add(o.id); p.put(V, `${cols[Number(ym.slice(5)) - 1]}${r}`, r6(o.value_std)); }
  }
  const D = '柴油(緊急發電機)';
  if (p.has(D) && !obs.some((o) => o.item_code === 'OIL-GEN')) { p.put(D, 'D8', ''); p.put(D, 'E24', ''); clear(D, ['G'], 10, 21); p.note(D, `${to} 年平台還沒有發電機測試或加油紀錄，測試時間先留白，推估公式不計`); }
  const R = '冷媒';
  if (p.has(R)) {
    const rowOf = new Map(); const fresh = new Set();
    for (let r = 4; r < 300; r++) { const no = p.get(R, `B${r}`); if (!no || n(no) === null) { if (/合計/.test(no || '')) break; continue; } rowOf.set(String(no), r); if (p.get(R, `F${r}`)) p.put(R, `H${r}`, ''); else fresh.add(r); }
    for (const x of refrigerantRows(org, year)) {
      const r = rowOf.get(String(x.項次)); if (!r) { p.note(R, `項次 ${x.項次} ${x.設備} ${x.型號}：原檔沒有這一列`); continue; }
      const cols = [['C', '位置'], ['F', '冷媒'], ['G', '初始量(kg)'], ['H', `${to}年填充量(kg)`], ['I', '數量'], ['J', '排放因子'], ['K', '使用年比率'], ...(fresh.has(r) ? [['D', '設備'], ['E', '型號'], ['L', '設備類型'], ['P', '備註']] : [])];
      for (const [col, k] of cols) if (x[k] !== undefined && x[k] !== null) p.put(R, `${col}${r}`, x[k]);
      if (x['初始量(kg)'] === null) p.note(R, `項次 ${x.項次} ${x.設備} ${x.型號}：冷媒種類與填充量待查，未計入`);
    }
  }
  return obs;
}

// 只看幾頁時其他頁設為隱藏（不能刪，公式會斷），並停在第一個看得到的頁
function showOnly(buf, names) {
  const F = unzip(buf); let wb = F.get('xl/workbook.xml').toString('utf8'); const un = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  let i = -1; let first = -1;
  wb = wb.replace(/<sheet\b[^>]*\/>/g, (t) => { i++; const keep = names.has(un(/\bname="([^"]*)"/.exec(t)[1])); if (keep && first < 0) first = i; const clean = t.replace(/\s+state="[^"]*"/, ''); return keep ? clean : clean.replace(/\/>$/, ' state="hidden"/>'); });
  if (first < 0) return buf;
  wb = /\bactiveTab="/.test(wb) ? wb.replace(/\bactiveTab="\d+"/, `activeTab="${first}"`) : wb.replace(/<workbookView\b/, `<workbookView activeTab="${first}"`);
  wb = wb.replace(/\bfirstSheet="\d+"/, 'firstSheet="0"');
  F.set('xl/workbook.xml', Buffer.from(wb, 'utf8'));
  for (const [k, v] of F) if (/^xl\/worksheets\/[^/]+\.xml$/.test(k)) F.set(k, Buffer.from(v.toString('utf8').replace(/\btabSelected="1"/, 'tabSelected="0"'), 'utf8'));
  return zip(F);
}
// 改過值就要整本重算；樞紐分析開檔時重新整理
function recalc(buf) {
  const F = unzip(buf); let wb = F.get('xl/workbook.xml').toString('utf8');
  wb = /<calcPr\b/.test(wb) ? wb.replace(/<calcPr\b(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"') : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  F.set('xl/workbook.xml', Buffer.from(wb, 'utf8'));
  for (const [k, v] of F) if (/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(k)) F.set(k, Buffer.from(v.toString('utf8').replace(/<pivotCacheDefinition\b(?![^>]*refreshOnLoad)/, '<pivotCacheDefinition refreshOnLoad="1"'), 'utf8'));
  return zip(F);
}

// 回 { buffer, filename, changes, notes }。tail(changes, notes)＝要接在最後的工作表（活頁簿 buffer）；only＝只顯示這幾頁
export async function originalWorkbook(ctx, org, year, src, { only = null, tail = null } = {}) {
  let out = null; const changes = []; const notes = []; const used = new Set(); let pool = [];
  for (const f of src.files) {
    const raw = await readFile(f.storage_key || q.get('SELECT storage_key FROM evidence_files WHERE id = ?', f.id).storage_key);
    let buf;
    if (src.mode === 'collect' && src.year === year) {
      // 同年度：收集表既有的填值邏輯，只取真的不同的格子套回原檔（其餘位元組不動）
      const filled = readWorkbook((await exportCollectWorkbook(ctx, { orgId: org.id, year, evidenceId: f.id })).buffer).sheets;
      const p = new Patch(raw);
      for (const [name, sh] of p.sheets) for (const ref of new Set([...sh.cells.keys(), ...(filled.get(name)?.cells.keys() || [])])) {
        if (p.formula(name, ref)) continue; const v = filled.get(name)?.cells.get(ref); const o = sh.cells.get(ref);
        if (v === o || (v === undefined && n(o) === null)) continue;
        if (v === undefined) { if (q.get("SELECT 1 FROM observations WHERE org_id = ? AND quality_status <> 'superseded' AND substr(period_start, 1, 4) = ? AND abs(value_std - ?) < 0.006", org.id, String(year), n(o))) continue;   // 改由帳單登錄、數值相同
          p.note(name, `${ref} 原檔 ${o}，平台沒有對應的紀錄`); continue; }
        p.put(name, ref, n(v) !== null ? n(v) : v, '平台值');
      }
      buf = p.map.size ? recalc(p.build()) : raw; changes.push(...p.changes); notes.push(...p.notes);
    } else {
      const p = new Patch(src.mode === 'collect' ? growRefrigerant(pruneWorkbook(raw, { images: false }), org, year) : src.mode === 'keyed' ? clearFilters(org.code === '804' ? repairQuality(raw, changes) : raw) : raw);
      if (src.mode === 'collect') pool = applyCollectYear(p, org, src.year, year, used);
      else if (src.mode === 'keyed') applyKeyed(p, org, year);
      else if (src.mode === 'rows') applyRows(p, org, year);
      else apply803(p, org, year);
      buf = p.map.size ? recalc(p.build()) : p.buf; changes.push(...p.changes); notes.push(...p.notes);   // 換年度時前一年的佐證照片不帶過去
    }
    out = out ? mergeWorkbooks(out, buf) : buf;
  }
  // 換年度的收集表：A、B 檔都填完還沒用到的紀錄才算對不到
  for (const o of pool) if (!used.has(o.id) && o.semantics !== 'cost' && !/^elec_(contract|peak|power)|^beds$/.test(o.metric_code) && o.period_start.startsWith(String(year)))
    notes.push({ sheet: '', text: `${o.asset_name}｜${o.metric_name}｜${o.period_start}～${exclusiveEndToInclusive(o.period_end)}：${r6(o.value_std)} ${o.std_unit}（原檔沒有對應的格子）` });
  if (tail) out = mergeWorkbooks(out, tail(changes, notes));
  if (only) out = showOnly(out, only);
  return { buffer: out, changes, notes, sheetNames: [...readWorkbook(out).sheets.keys()] };
}
