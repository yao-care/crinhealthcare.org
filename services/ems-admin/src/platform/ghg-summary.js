// 盤查總表：一次下載某院某年度所有盤查活動數據（Excel），印出來給院內各承辦核對；核對無誤在平台按〔同意〕。
//
// 活頁簿：
//   總表      每個標的 × 指標（× 資料來源）一列，1～12 月＋跨月＋全年合計
//   明細頁    照該院習慣的盤查工作簿頁籤（summary-formats.js）排，每筆原始紀錄一列，標的小計；頁尾簽名欄
//   覆核紀錄  每一頁的覆核碼、狀態、覆核人、時間、意見
//
// 覆核：以「頁」為單位（各承辦管各自的頁）。覆核碼＝該頁所有紀錄（id、版本、值）的雜湊前 8 碼，
// 印出來的紙本與畫面上的覆核碼一致才是同一份資料；同意後資料又變動，狀態自動變成「資料已變動，需重新覆核」。
// 覆核只記錄核對結果，不改任何數值，也不取代採用值裁決流程。
import { q, insert, newId, nowIso, audit, sha256 } from './db.js';
import { assertCan, can } from './authz.js';
import { bad, conflict, notFound, j, round, exclusiveEndToInclusive, parseDate } from './util.js';
import { buildWorkbook } from '../xlsx.js';
import { TABS, tabOf } from './ghg-sheets.js';
import { FORMATS, matches } from './summary-formats.js';
import { notifyRole } from './collab.js';
import { rosterFor } from './collect-workbook.js';

const STATE_ZH = { measured: '實測', estimated: '推估', calculated: '計算', missing: '缺漏', zero: '零', unknown: '未知', not_applicable: '不適用' };
const QUALITY_ZH = { valid: '通過', warning: '警示', pending_validation: '待檢核', invalid: '不通過', rejected: '退回' };
const UNIT_ZH = { kWh: '度', L: '公升', kg: '公斤', person_h: '人時', bed_day: '人日', visit: '人次', m3: '立方公尺', Nm3: '立方公尺', TWD: '元', t: '公噸' };
const unitZh = (u) => UNIT_ZH[u] || u || '';
const roc = (y) => y - 1911;

function orgOf(orgId) { const o = q.get('SELECT id, code, name FROM organizations WHERE id = ?', orgId); if (!o) throw notFound('院所'); return o; }

// 盤查相關的標的：有盤查表單頁籤的（含盤查扣除項），加上營運數據（ACT-*）
function ghgAssets(orgId) {
  return q.all(`SELECT a.id, a.name, a.attrs, a.item_id, i.code AS item_code FROM assets a LEFT JOIN inventory_items i ON i.id = a.item_id
    WHERE a.org_id = ? AND a.status <> 'archived' ORDER BY a.name`, orgId)
    .map((a) => ({ ...a, attrs: j(a.attrs, {}) }))
    .filter((a) => tabOf(a) || String(a.item_code || '').startsWith('ACT-'));
}

// 標的 → 頁：先照該院格式，沒對到的照環境部表單頁籤，營運數據另一頁
function assignSheets(org, assets) {
  const fmt = FORMATS[org.code];
  const order = [...new Set([...(fmt?.sheets || []).map((s) => s.name), ...TABS.map((t) => t.name), '營運數據'])];
  const by = new Map(order.map((n) => [n, []]));
  for (const a of assets) {
    const hit = fmt?.sheets.find((s) => matches(s, a, tabOf));
    const name = hit ? hit.name : tabOf(a) ? TABS.find((t) => t.key === tabOf(a)).name : '營運數據';
    by.get(name).push(a);
  }
  return { label: fmt?.label || '環境部溫室氣體盤查表單', sheets: order.filter((n) => by.get(n).length).map((n) => ({ name: n, assets: by.get(n) })) };
}

function loadObs(ctx, orgId, assets, year) {
  if (!assets.length) return [];
  const sensitive = can(ctx, 'view.sensitive', orgId);
  const ids = assets.map((a) => a.id);
  return q.all(`SELECT o.*, m.name AS metric_name, m.semantics, s.name AS source_name,
      (SELECT group_concat(e.filename, '、') FROM observation_evidence oe JOIN evidence_files e ON e.id = oe.evidence_id WHERE oe.observation_id = o.id) AS evidence
    FROM observations o JOIN metrics m ON m.code = o.metric_code LEFT JOIN data_sources s ON s.id = o.source_id
    WHERE o.asset_id IN (${ids.map(() => '?').join(',')}) AND o.quality_status <> 'superseded' AND substr(o.period_start, 1, 4) = ?
    ORDER BY o.metric_code, o.period_start, o.id`, ...ids, String(year))
    .filter((o) => sensitive || o.semantics !== 'cost');
}

function years(orgId, assets) {
  if (!assets.length) return [];
  const ids = assets.map((a) => a.id);
  return q.all(`SELECT CAST(substr(period_start, 1, 4) AS INTEGER) y, COUNT(*) n FROM observations WHERE asset_id IN (${ids.map(() => '?').join(',')}) AND quality_status <> 'superseded' GROUP BY y`, ...ids);
}

const hashOf = (obs, rosters = []) => sha256(JSON.stringify([obs.map((o) => [o.id, o.version, o.value_std, o.value_state]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), rosters])).slice(0, 8).toUpperCase();
// 冷媒、滅火器等以設備清冊（attrs.devices，分年度）記，不是逐筆數值；只取該年度的清冊
const rosterOf = (a, y) => { const r = rosterFor(a.attrs, y); return r?.year === y && r.rows?.length ? r : null; };

function build(ctx, orgId, year) {
  assertCan(ctx, 'view.internal', orgId);
  const org = orgOf(orgId);
  const assets = ghgAssets(orgId);
  const yc = years(orgId, assets);
  const ys = yc.map((r) => r.y);
  // 預設：有像樣資料量（≥20 筆）的最新年度；某年只有零星一兩筆時不要跳過去
  const Y = Number(year) || [...yc].sort((a, b) => b.y - a.y).find((r) => r.n >= 20)?.y || [...yc].sort((a, b) => b.n - a.n)[0]?.y || new Date().getFullYear();
  const obs = loadObs(ctx, orgId, assets, Y);
  const byAsset = new Map();
  for (const o of obs) { if (!byAsset.has(o.asset_id)) byAsset.set(o.asset_id, []); byAsset.get(o.asset_id).push(o); }
  const { label, sheets } = assignSheets(org, assets);
  const reviews = latestReviews(orgId, Y);
  const out = sheets.map((s) => {
    const list = s.assets.flatMap((a) => byAsset.get(a.id) || []);
    const rosters = s.assets.map((a) => rosterOf(a, Y)).filter(Boolean);
    const code = hashOf(list, rosters.map((r) => r.rows));
    const r = reviews.get(s.name) || null;
    return { name: s.name, assets: s.assets, obs: list, code, rosterRows: rosters.reduce((t, r) => t + r.rows.length, 0),
      assetsWithData: s.assets.filter((a) => byAsset.has(a.id) || rosterOf(a, Y)).length,
      review: r ? { decision: r.decision, by: r.reviewer_name, at: r.at, note: r.note, code: r.data_hash, stale: r.data_hash !== code } : null };
  });
  return { org, year: Y, years: [...new Set([Y, ...ys])].sort((a, b) => b - a), format: label, sheets: out, byAsset, roster: (a) => rosterOf(a, Y) };
}

function latestReviews(orgId, year) {
  const m = new Map();
  for (const r of q.all('SELECT * FROM summary_reviews WHERE org_id = ? AND year = ? ORDER BY at', orgId, year)) m.set(r.sheet_name, r);
  return m;
}

const reviewText = (r) => {
  if (!r) return '未覆核';
  const who = `${r.by}，${r.at.slice(0, 16).replace('T', ' ')}`;
  if (r.stale) return `資料已變動，需重新覆核（原${r.decision === 'approve' ? '同意' : '退回'}：${who}）`;
  return r.decision === 'approve' ? `已同意（${who}）` : `退回（${who}）：${r.note || ''}`;
};

// ── 畫面：各頁筆數與覆核狀態 ──
export function summaryStatus(ctx, orgId, year) {
  const b = build(ctx, orgId, year);
  return { year: b.year, years: b.years, format: b.format, canReview: can(ctx, 'summary.review', orgId),
    sheets: b.sheets.map((s) => ({ name: s.name, assets: s.assets.length, assetsWithData: s.assetsWithData, records: s.obs.length, rosterRows: s.rosterRows, code: s.code,
      review: s.review, reviewText: reviewText(s.review) })) };
}

// ── 覆核：同意／退回 ──
export function reviewSheet(ctx, orgId, { year, sheet, decision, note, code, codes } = {}) {
  assertCan(ctx, 'summary.review', orgId);
  if (!['approve', 'return'].includes(decision)) throw bad('decision 須為 approve 或 return');
  if (decision === 'return' && !String(note || '').trim()) throw bad('退回請寫明哪裡不對');
  const b = build(ctx, orgId, year);
  // sheet＝'*'：整份同意，只處理還沒同意（或同意後資料變動）的頁；codes＝{ 頁名: 畫面上的覆核碼 }
  const done = (s) => s.review && !s.review.stale && s.review.decision === 'approve';
  const sheets = sheet === '*' ? b.sheets.filter((s) => (s.obs.length || s.rosterRows) && !(decision === 'approve' && done(s))) : b.sheets.filter((s) => s.name === sheet);
  if (!sheets.length) throw sheet === '*' ? conflict('沒有待覆核的頁') : notFound('頁籤');
  const want = sheet === '*' ? codes || {} : code ? { [sheet]: code } : {};
  const changed = sheets.filter((s) => want[s.name] && String(want[s.name]).toUpperCase() !== s.code);
  if (changed.length) throw conflict(`${changed.map((s) => `「${s.name}」`).join('')}的資料在你載入後有變動，請重新整理並下載核對`);
  const user = q.get('SELECT display_name FROM users WHERE id = ?', ctx.userId);
  const t = nowIso();
  for (const s of sheets) {
    const id = newId('srv');
    insert('summary_reviews', { id, org_id: orgId, year: b.year, sheet_name: s.name, data_hash: s.code, records: s.obs.length, decision, note: String(note || '').trim() || null,
      reviewer: ctx.userId, reviewer_name: user?.display_name || ctx.name || ctx.userId, at: t });
    audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: decision === 'approve' ? 'summary.approve' : 'summary.return', targetType: 'summary_review', targetId: id,
      after: { year: b.year, sheet: s.name, code: s.code, records: s.obs.length, note: note || null } });
  }
  if (decision === 'return') notifyRole(orgId, 'obs.write', 'summary.returned', `盤查總表退回：${roc(b.year)} 年 ${sheets.map((s) => s.name).join('、')}`, String(note).trim(), '#/inventory', ctx.userId);
  return { year: b.year, sheets: sheets.map((s) => ({ name: s.name, code: s.code, decision })) };
}

// ── Excel ──
const C = (v, s = 'cell') => ({ v, s });
const N = (v, s = 'num') => ({ v: v === null || v === undefined ? '' : round(v, 4), s });
const monthOf = (o) => {
  const span = (parseDate(o.period_end) - parseDate(o.period_start)) / 86400000;
  return span <= 32 ? Number(o.period_start.slice(5, 7)) : null;
};

export function summaryWorkbook(ctx, orgId, year) {
  const b = build(ctx, orgId, year);
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const head = `${b.org.name} ${roc(b.year)} 年（${b.year}）`;
  const sign = [C('承辦人：＿＿＿＿＿＿＿＿　　覆核人：＿＿＿＿＿＿＿＿　　日期：＿＿＿＿＿＿＿＿', 'bold')];
  const out = [];

  // 總表
  const rows = [[C(`${head}溫室氣體盤查活動數據總表`, 'title')],
    [C(`匯出 ${now}｜明細依「${b.format}」頁籤排列｜每頁右上的覆核碼與平台畫面一致才是同一份資料`, 'note')], []];
  const H = ['頁籤', '項目', '指標', '單位', ...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), '跨月／年度', '全年合計', '筆數', '說明'];
  rows.push(H.map((h) => C(h, 'head')));
  for (const s of b.sheets) for (const a of s.assets) {
    const list = b.byAsset.get(a.id) || [];
    const ro = b.roster(a);
    if (!list.length) { rows.push([C(s.name), C(a.name), C(ro ? `設備清冊 ${ro.rows.length} 列（見「${s.name}」頁）` : '（本年度尚無資料）'), C(''), ...Array(12).fill(C('')), C(''), C(''), N(0), C('')]); continue; }
    const groups = new Map();
    for (const o of list) { const k = `${o.metric_code}|${o.source_name || ''}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); }
    const multiSrc = new Set([...groups.keys()].map((k) => k.split('|')[0])).size < groups.size;
    for (const [k, g] of groups) {
      const m = Array(12).fill(null); let cross = null; let total = 0;
      for (const o of g) { if (o.value_std === null) continue; const mm = monthOf(o); total += o.value_std; if (mm) m[mm - 1] = (m[mm - 1] || 0) + o.value_std; else cross = (cross || 0) + o.value_std; }
      const notes = [];
      if (a.attrs.ghgDeduct) notes.push('盤查扣除');
      if (a.attrs.aggregate || /合計/.test(a.name)) notes.push('合計項');
      if (ro) notes.push(`另有設備清冊 ${ro.rows.length} 列`);
      if (g.some((o) => o.value_state === 'estimated')) notes.push('含推估');
      if (g.some((o) => o.value_std === null)) notes.push('含缺漏');
      if (multiSrc) notes.push(`來源：${k.split('|')[1] || '未註明'}`);
      rows.push([C(s.name), C(a.name), C(g[0].metric_name), C(unitZh(g[0].std_unit)), ...m.map((v) => N(v)), N(cross), N(total, 'boldnum'), N(g.length), C(notes.join('；'))]);
    }
  }
  rows.push([], sign);
  out.push({ name: '總表', rows, cols: [18, 26, 16, 8, ...Array(12).fill(10), 11, 13, 6, 20], print: { landscape: true, titleRows: 4, freeze: 4 } });

  // 明細頁
  for (const s of b.sheets) {
    const r = [[C(`${head}｜${s.name}`, 'title')],
      [C(`匯出 ${now}｜覆核碼 ${s.code}｜${reviewText(s.review)}`, 'note')], []];
    const rosters = [];
    r.push(['項目', '期間起', '期間迄', '指標', '數值', '單位', '性質', '資料來源', '佐證', '備註', '檢核'].map((h) => C(h, 'head')));
    for (const a of s.assets) {
      const list = b.byAsset.get(a.id) || [];
      const ro = b.roster(a);
      if (!list.length && !ro) continue;   // 沒資料的標的只列在總表，明細頁不佔版面
      if (ro) rosters.push([a, ro]);
      const byMetric = new Map();
      for (const o of list) { if (!byMetric.has(o.metric_code)) byMetric.set(o.metric_code, []); byMetric.get(o.metric_code).push(o); }
      for (const [, g] of byMetric) {
        for (const o of g) r.push([C(a.name), C(o.period_start), C(exclusiveEndToInclusive(o.period_end)), C(o.metric_name), N(o.value_std), C(unitZh(o.std_unit)),
          C(STATE_ZH[o.value_state] || o.value_state || ''), C(o.source_name || ''), C(o.evidence || ''), C(o.note || ''), C(QUALITY_ZH[o.quality_status] || o.quality_status)]);
        if (g.length > 1) r.push([C(`${a.name} 小計`, 'bold'), C(''), C(''), C(g[0].metric_name, 'bold'), N(g.reduce((t, o) => t + (o.value_std || 0), 0), 'boldnum'), C(unitZh(g[0].std_unit), 'bold'), C(''), C(''), C(''), C(''), C('')]);
      }
    }
    // 設備清冊：照清冊原欄位逐列列出
    for (const [a, ro] of rosters) {
      const keys = [...new Set(ro.rows.flatMap((x) => Object.keys(x)))];
      r.push([], [C(`${a.name}｜設備清冊（${roc(ro.year)} 年，${ro.rows.length} 列${ro.from ? `，來源：${ro.from}` : ''}）`, 'bold')], keys.map((k) => C(k, 'head')));
      for (const x of ro.rows) r.push(keys.map((k) => (typeof x[k] === 'number' ? N(x[k]) : C(x[k] ?? ''))));
    }
    r.push([], sign);
    out.push({ name: s.name, rows: r, cols: [28, 11, 11, 16, 13, 8, 7, 18, 30, 24, 7], print: { landscape: true, titleRows: 4, freeze: 4 } });
  }

  // 覆核紀錄
  const rv = [[C(`${head}盤查總表覆核紀錄`, 'title')], [C(`匯出 ${now}`, 'note')], [],
    ['頁籤', '標的數', '筆數', '覆核碼', '覆核狀態', '覆核人', '時間', '意見'].map((h) => C(h, 'head'))];
  for (const s of b.sheets) rv.push([C(s.name), N(s.assets.length), N(s.obs.length + s.rosterRows), C(s.code),
    C(!s.review ? '未覆核' : s.review.stale ? '資料已變動，需重新覆核' : s.review.decision === 'approve' ? '已同意' : '退回'),
    C(s.review?.by || ''), C(s.review ? s.review.at.slice(0, 16).replace('T', ' ') : ''), C(s.review?.note || '')]);
  out.push({ name: '覆核紀錄', rows: rv, cols: [30, 8, 8, 11, 22, 14, 17, 30], print: { landscape: true, titleRows: 4 } });

  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'summary.export', targetType: 'org', targetId: orgId, after: { year: b.year, sheets: b.sheets.map((s) => [s.name, s.code]) } });
  const { buffer } = buildWorkbook(out);
  return { buffer, filename: `${b.org.name}_${roc(b.year)}年盤查總表_${now.slice(0, 10).replace(/-/g, '')}.xlsx` };
}
