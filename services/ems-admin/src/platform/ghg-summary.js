// 盤查總表：一次下載某院某年度所有盤查活動數據（Excel），印出來核對數字。
//
// 活頁簿：
//   總表      每個標的 × 指標（× 資料來源）一列，1～12 月＋跨月＋全年合計
//   明細頁    照該院習慣的盤查工作簿頁籤（summary-formats.js）排，每筆原始紀錄一列，標的小計；頁尾簽名欄
//   （以上是平台統一格式 summaryWorkbook；院方有自己的盤查工作簿時，預設下載原檔格式 originalSummary：
//     原檔原封不動，只改寫平台數值不同的格子，最後加「平台對照」「確認紀錄」兩頁）
//   確認紀錄  每一頁的覆核碼、邀請了誰、確認狀態、確認人、時間、意見
//
// 確認流程（以「頁」為單位）：承辦挑頁 →〔邀請確認〕指定負責的長官（院內帳號）→ 長官收到通知，在「數字確認」下載自己那幾頁核對
// →〔同意〕或〔退回〕（退回要寫哪裡不對，通知邀請的承辦）。只有被邀請的人能按；承辦自己不能替長官同意。
// 覆核碼＝該頁所有紀錄（id、版本、值）的雜湊前 8 碼，紙本與畫面上的覆核碼一致才是同一份資料；
// 同意後資料又變動，狀態自動變成「資料已變動，需重新確認」。確認只記錄結果，不改任何數值，也不取代採用值裁決流程。
import { q, insert, newId, nowIso, audit, sha256 } from './db.js';
import { assertCan, can } from './authz.js';
import { bad, conflict, notFound, j, round, exclusiveEndToInclusive, parseDate } from './util.js';
import { buildWorkbook } from '../xlsx.js';
import { TABS, tabOf } from './ghg-sheets.js';
import { FORMATS, matches } from './summary-formats.js';
import { notify } from './collab.js';
import { orgsFor } from './authz.js';
import { rosterFor } from './collect-workbook.js';
import { originalOf, originalWorkbook } from './original-export.js';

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
// withOriginal：該年度有院方原檔時，原檔裡的彙整頁（derived）、說明頁（info）也列出來
function assignSheets(org, assets, withOriginal) {
  const fmt = FORMATS[org.code]; const extra = (s) => s.derived || s.info;
  const order = [...new Set([...(fmt?.sheets || []).map((s) => s.name), ...TABS.map((t) => t.name), '營運數據'])];
  const by = new Map(order.map((n) => [n, []]));
  for (const a of assets) {
    const hit = fmt?.sheets.find((s) => !extra(s) && matches(s, a, tabOf));
    const name = hit ? hit.name : tabOf(a) ? TABS.find((t) => t.key === tabOf(a)).name : '營運數據';
    by.get(name).push(a);
  }
  const own = new Set((fmt?.sheets || []).filter((s) => !extra(s)).flatMap((s) => by.get(s.name)));
  const kind = new Map();
  if (withOriginal) for (const s of (fmt?.sheets || []).filter(extra)) { kind.set(s.name, s.info ? 'info' : 'derived'); if (s.derived) by.set(s.name, [...own].filter((a) => matches(s, a, tabOf))); }
  return { label: fmt?.label || '環境部溫室氣體盤查表單', sheets: order.filter((n) => by.get(n).length || kind.get(n) === 'info').map((n) => ({ name: n, kind: kind.get(n) || 'data', assets: by.get(n) })) };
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
  const { label, sheets } = assignSheets(org, assets, !!originalOf(ctx, org, Y));
  const reviews = latestReviews(orgId, Y);
  const invites = pendingInvites(orgId, Y);
  const out = sheets.map((s) => {
    const list = s.assets.flatMap((a) => byAsset.get(a.id) || []);
    const rosters = s.assets.map((a) => rosterOf(a, Y)).filter(Boolean);
    const code = hashOf(list, rosters.map((r) => r.rows));
    const r = reviews.get(s.name) || null;
    return { name: s.name, kind: s.kind, assets: s.assets, obs: list, code, rosterRows: rosters.reduce((t, r) => t + r.rows.length, 0),
      assetsWithData: s.assets.filter((a) => byAsset.has(a.id) || rosterOf(a, Y)).length,
      review: r ? { decision: r.decision, by: r.reviewer_name, at: r.at, note: r.note, code: r.data_hash, stale: r.data_hash !== code } : null,
      invites: invites.filter((x) => x.sheet_name === s.name).map((x) => ({ id: x.id, reviewer: x.reviewer, reviewerName: x.reviewer_name, by: x.requested_by_name, at: x.created_at, note: x.note })) };
  });
  return { org, year: Y, years: [...new Set([Y, ...ys])].sort((a, b) => b - a), format: label, sheets: out, byAsset, roster: (a) => rosterOf(a, Y) };
}

function latestReviews(orgId, year) {
  const m = new Map();
  for (const r of q.all('SELECT * FROM summary_reviews WHERE org_id = ? AND year = ? ORDER BY at', orgId, year)) m.set(r.sheet_name, r);
  return m;
}
const pendingInvites = (orgId, year) => q.all("SELECT * FROM summary_review_requests WHERE org_id = ? AND year = ? AND status = 'pending' ORDER BY created_at", orgId, year);

const reviewText = (s) => {
  const r = s.review; const wait = (s.invites || []).map((x) => x.reviewerName);
  const waiting = wait.length ? `待 ${wait.join('、')} 確認` : '';
  if (!r) return waiting || '未邀請確認';
  const who = `${r.by}，${r.at.slice(0, 16).replace('T', ' ')}`;
  const last = r.stale ? `資料已變動，需重新確認（原${r.decision === 'approve' ? '同意' : '退回'}：${who}）` : r.decision === 'approve' ? `已同意（${who}）` : `退回（${who}）：${r.note || ''}`;
  return [last, waiting].filter(Boolean).join('；');
};
const userName = (id) => q.get('SELECT display_name FROM users WHERE id = ?', id)?.display_name || id;

// ── 承辦畫面：各頁筆數、覆核碼、邀請與確認狀態 ──
export function summaryStatus(ctx, orgId, year) {
  const b = build(ctx, orgId, year);
  const src = originalOf(ctx, b.org, b.year);
  return { year: b.year, years: b.years, format: b.format, canInvite: can(ctx, 'summary.review', orgId),
    original: src ? { files: src.files.map((f) => f.filename), year: src.year } : null,
    sheets: b.sheets.map((s) => ({ name: s.name, kind: s.kind, assets: s.assets.length, assetsWithData: s.assetsWithData, records: s.obs.length, rosterRows: s.rosterRows, code: s.code,
      review: s.review, invites: s.invites, reviewText: reviewText(s) })) };
}

// 可以邀請的人：本院有帳號、看得到盤點資料的同仁（不含自己、不含全平台系統管理員）
export function reviewerCandidates(ctx, orgId) {
  assertCan(ctx, 'summary.review', orgId);
  const rows = q.all(`SELECT DISTINCT u.id, u.display_name, u.unit, g.role FROM users u JOIN grants g ON g.user_id = u.id
    WHERE u.status = 'active' AND g.revoked_at IS NULL AND g.scope_type = 'org' AND g.role <> 'sysadmin' ORDER BY u.display_name`);
  const by = new Map();
  for (const r of rows) {
    if (r.id === ctx.userId) continue;
    const c = { userId: r.id, grants: q.all('SELECT * FROM grants WHERE user_id = ? AND revoked_at IS NULL', r.id) };
    if (!orgsFor(c, 'view.internal').includes(orgId)) continue;
    if (!by.has(r.id)) by.set(r.id, { id: r.id, name: r.display_name, unit: r.unit || '', roles: [] });
    by.get(r.id).roles.push(r.role);
  }
  return [...by.values()];
}

// ── 承辦：邀請長官確認（sheets：頁名陣列；reviewerIds：被邀請的人）──
export function inviteReview(ctx, orgId, { year, sheets, reviewerIds, note } = {}) {
  assertCan(ctx, 'summary.review', orgId);
  const b = build(ctx, orgId, year);
  const want = Array.isArray(sheets) ? sheets : [];
  const picked = b.sheets.filter((s) => want.includes(s.name));
  if (!picked.length) throw bad('請勾選要確認的頁');
  const empty = picked.filter((s) => !s.obs.length && !s.rosterRows);
  if (empty.length) throw bad(`${empty.map((s) => `「${s.name}」`).join('')}這一年沒有資料，不用確認`);
  const allowed = new Map(reviewerCandidates(ctx, orgId).map((u) => [u.id, u]));
  const ids = [...new Set(Array.isArray(reviewerIds) ? reviewerIds : [])];
  if (!ids.length) throw bad('請選擇要邀請的長官');
  const notOk = ids.filter((id) => !allowed.has(id));
  if (notOk.length) throw bad('被邀請的人必須是本院、看得到盤點資料的帳號');
  const me = userName(ctx.userId); const t = nowIso(); const out = [];
  for (const rid of ids) {
    for (const s of picked) {
      if (q.get("SELECT 1 FROM summary_review_requests WHERE org_id = ? AND year = ? AND sheet_name = ? AND reviewer = ? AND status = 'pending'", orgId, b.year, s.name, rid)) continue;
      const id = newId('srq');
      insert('summary_review_requests', { id, org_id: orgId, year: b.year, sheet_name: s.name, data_hash: s.code, requested_by: ctx.userId, requested_by_name: me,
        reviewer: rid, reviewer_name: allowed.get(rid).name, note: String(note || '').trim() || null, status: 'pending', created_at: t });
      out.push({ id, sheet: s.name, reviewer: allowed.get(rid).name });
    }
    const mine = out.filter((x) => x.reviewer === allowed.get(rid).name);
    if (mine.length) notify(rid, 'summary.invite', `請確認 ${b.org.name} ${roc(b.year)} 年盤查數字（${mine.length} 頁）`,
      `${me} 邀請你確認：${mine.map((x) => x.sheet).join('、')}${note ? `。${String(note).trim()}` : ''}`, '#/confirm');
  }
  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'summary.invite', targetType: 'org', targetId: orgId, after: { year: b.year, invites: out } });
  return { year: b.year, invited: out.length };
}

export function cancelInvite(ctx, id) {
  const x = q.get('SELECT * FROM summary_review_requests WHERE id = ?', id); if (!x) throw notFound('邀請');
  assertCan(ctx, 'summary.review', x.org_id);
  if (x.status !== 'pending') throw conflict('這個邀請已經處理過了');
  q.run("UPDATE summary_review_requests SET status = 'cancelled', decided_at = ? WHERE id = ?", nowIso(), id);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: x.org_id, action: 'summary.invite_cancel', targetType: 'summary_review_request', targetId: id });
  return { ok: true };
}

// ── 長官：「數字確認」清單（待確認在前，已處理的列最近 50 筆）──
export function myInvites(ctx) {
  const rows = q.all(`SELECT r.*, o.name AS org_name FROM summary_review_requests r JOIN organizations o ON o.id = r.org_id
    WHERE r.reviewer = ? AND r.status <> 'cancelled' ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 200`, ctx.userId);
  const cache = new Map();
  const cur = (orgId, year) => { const k = `${orgId}|${year}`; if (!cache.has(k)) cache.set(k, build(ctx, orgId, year)); return cache.get(k); };
  const out = [];
  for (const r of rows) {
    if (r.status !== 'pending' && out.filter((x) => x.status !== 'pending').length >= 50) continue;
    let code = null; let records = null;
    if (r.status === 'pending') { try { const s = cur(r.org_id, r.year).sheets.find((x) => x.name === r.sheet_name); code = s?.code || null; records = s ? s.obs.length + s.rosterRows : 0; } catch { continue; } }
    out.push({ id: r.id, orgId: r.org_id, orgName: r.org_name, year: r.year, sheet: r.sheet_name, by: r.requested_by_name, at: r.created_at, note: r.note, status: r.status,
      code, records, decidedAt: r.decided_at, decisionNote: r.decision_note });
  }
  return out;
}

// ── 長官：同意／退回（ids：自己被邀請的項目；codes：{ id: 畫面上的覆核碼 }）──
export function reviewInvites(ctx, { ids, decision, note, codes } = {}) {
  if (!['approve', 'return'].includes(decision)) throw bad('decision 須為 approve 或 return');
  if (decision === 'return' && !String(note || '').trim()) throw bad('退回請寫明哪裡不對');
  const list = [...new Set(Array.isArray(ids) ? ids : [ids])].filter(Boolean).map((id) => q.get('SELECT * FROM summary_review_requests WHERE id = ?', id));
  if (!list.length || list.some((x) => !x)) throw notFound('邀請');
  if (list.some((x) => x.reviewer !== ctx.userId)) throw conflict('只有被邀請的人可以確認');
  if (list.some((x) => x.status !== 'pending')) throw conflict('有項目已經處理過了，請重新整理');
  const cache = new Map();
  const cur = (x) => { const k = `${x.org_id}|${x.year}`; if (!cache.has(k)) cache.set(k, build(ctx, x.org_id, x.year)); return cache.get(k).sheets.find((s) => s.name === x.sheet_name); };
  const changed = list.filter((x) => codes?.[x.id] && String(codes[x.id]).toUpperCase() !== cur(x)?.code);
  if (changed.length) throw conflict(`${changed.map((x) => `「${x.sheet_name}」`).join('')}的資料在你載入後有變動，請重新整理並下載核對`);
  const me = userName(ctx.userId); const t = nowIso(); const n = String(note || '').trim() || null;
  for (const x of list) {
    const s = cur(x); if (!s) throw notFound(`頁籤「${x.sheet_name}」`);
    const id = newId('srv');
    insert('summary_reviews', { id, org_id: x.org_id, year: x.year, sheet_name: x.sheet_name, data_hash: s.code, records: s.obs.length + s.rosterRows, decision, note: n,
      reviewer: ctx.userId, reviewer_name: me, at: t });
    q.run('UPDATE summary_review_requests SET status = ?, decided_at = ?, decision_note = ?, review_id = ? WHERE id = ?', decision === 'approve' ? 'approved' : 'returned', t, n, id, x.id);
    audit({ actor: ctx.userId, actorName: ctx.name, orgId: x.org_id, action: decision === 'approve' ? 'summary.approve' : 'summary.return', targetType: 'summary_review', targetId: id,
      after: { year: x.year, sheet: x.sheet_name, code: s.code, request: x.id, note: n } });
  }
  // 通知邀請的承辦（同一位承辦合併一則）
  const byReq = new Map();
  for (const x of list) { if (!byReq.has(x.requested_by)) byReq.set(x.requested_by, []); byReq.get(x.requested_by).push(x); }
  for (const [uid, xs] of byReq) notify(uid, decision === 'approve' ? 'summary.approved' : 'summary.returned',
    `${me}${decision === 'approve' ? '已同意' : '退回'}盤查數字：${xs.map((x) => x.sheet_name).join('、')}`, n || '', '#/inventory?sec=tree:summary');
  return { decided: list.length, decision };
}

// ── Excel ──
const C = (v, s = 'cell') => ({ v, s });
const N = (v, s = 'num') => ({ v: v === null || v === undefined ? '' : round(v, 4), s });
const monthOf = (o) => {
  const span = (parseDate(o.period_end) - parseDate(o.period_start)) / 86400000;
  return span <= 32 ? Number(o.period_start.slice(5, 7)) : null;
};

// 確認紀錄頁
function confirmSheet(b, head, now) {
  const rv = [[C(`${head}盤查數字確認紀錄`, 'title')], [C(`匯出 ${now}`, 'note')], [],
    ['頁籤', '標的數', '筆數', '覆核碼', '待確認（已邀請）', '確認狀態', '確認人', '時間', '意見'].map((h) => C(h, 'head'))];
  for (const s of b.sheets.filter((x) => x.kind !== 'info')) rv.push([C(s.name), N(s.assets.length), N(s.obs.length + s.rosterRows), C(s.code), C(s.invites.map((x) => x.reviewerName).join('、')),
    C(!s.review ? '未確認' : s.review.stale ? '資料已變動，需重新確認' : s.review.decision === 'approve' ? '已同意' : '退回'),
    C(s.review?.by || ''), C(s.review ? s.review.at.slice(0, 16).replace('T', ' ') : ''), C(s.review?.note || '')]);
  return ({ name: '確認紀錄', rows: rv, cols: [30, 8, 8, 11, 18, 20, 14, 17, 30], print: { landscape: true, titleRows: 4 } });
}

// ── 原檔格式：該院有自己的盤查工作簿就用它；沒有（或該年度沒有原檔）回平台統一格式 ──
export async function originalSummary(ctx, orgId, year, { sheets } = {}) {
  const b = build(ctx, orgId, year);
  const src = originalOf(ctx, b.org, b.year);
  if (!src) return summaryWorkbook(ctx, orgId, year, { sheets });
  if (sheets?.length) { b.sheets = b.sheets.filter((s) => sheets.includes(s.name)); if (!b.sheets.length) throw notFound('頁籤'); }
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const head = `${b.org.name} ${roc(b.year)} 年（${b.year}）`;
  const tail = (changes, notes) => {
    const r = [[C(`${head}平台數值與原檔對照`, 'title')],
      [C(`匯出 ${now}｜範本：${src.files.map((f) => f.filename).join('、')}${src.year !== b.year ? `（${roc(src.year)} 年格式，資料格換成 ${roc(b.year)} 年平台數值）` : ''}｜前面各頁是原檔，只有下列格子依平台數值改寫`, 'note')], [],
      ['頁籤', '儲存格', '原檔', '平台', '說明'].map((h) => C(h, 'head'))];
    if (!changes.length) r.push([C(src.year === b.year ? '（平台數值與原檔一致，沒有改寫任何格子）' : '（換年度重填，不逐格列出）'), C(''), C(''), C(''), C('')]);
    const val = (v) => (typeof v === 'number' || (v !== '' && Number.isFinite(Number(v))) ? N(Number(v)) : C(v));
    for (const c of changes) r.push([C(c.sheet), C(c.ref), val(c.from), val(c.to), C(c.why)]);
    if (notes.length) { r.push([], [C('平台有、但原檔放不進去或合計不一致的資料（未寫入前面各頁）', 'bold')], ['頁籤', '說明'].map((h) => C(h, 'head'))); for (const x of notes) r.push([C(x.sheet || '—'), C(x.text)]); }
    return buildWorkbook([{ name: '平台對照', rows: r, cols: [30, 40, 14, 14, 50], print: { landscape: true, titleRows: 4 } }, confirmSheet(b, head, now)]).buffer;
  };
  // 長官只看被邀請的頁；某年度原檔的頁籤名稱不同時（例：803 的 112 年）用環境部表單頁籤名稱對
  const only = sheets?.length ? new Set(['平台對照', '確認紀錄', ...b.sheets.flatMap((s) => [s.name, ...s.assets.map((a) => TABS.find((t) => t.key === tabOf(a))?.name).filter(Boolean)])]) : null;
  const r = await originalWorkbook(ctx, b.org, b.year, src, { tail, only });
  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'summary.export', targetType: 'org', targetId: orgId, after: { year: b.year, format: 'original', template: src.files.map((f) => f.id), changes: r.changes.length, notes: r.notes.length, sheets: b.sheets.map((s) => [s.name, s.code]) } });
  return { buffer: r.buffer, filename: `${b.org.name}_${roc(b.year)}年盤查總表_${now.slice(0, 10).replace(/-/g, '')}.xlsx`, changes: r.changes, notes: r.notes };
}

// sheets：只匯出這幾頁（長官下載自己被邀請確認的頁）；不給＝整本
export function summaryWorkbook(ctx, orgId, year, { sheets } = {}) {
  const b = build(ctx, orgId, year);
  b.sheets = b.sheets.filter((s) => s.kind === 'data');
  if (sheets?.length) { b.sheets = b.sheets.filter((s) => sheets.includes(s.name)); if (!b.sheets.length) throw notFound('頁籤'); }
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const head = `${b.org.name} ${roc(b.year)} 年（${b.year}）`;
  const sign = [C('承辦人：＿＿＿＿＿＿＿＿　　確認長官：＿＿＿＿＿＿＿＿　　日期：＿＿＿＿＿＿＿＿', 'bold')];
  const out = [];

  // 總表
  const rows = [[C(`${head}溫室氣體盤查活動數據總表`, 'title')],
    [C(`匯出 ${now}｜明細依「${b.format}」頁籤排列｜每頁上方的覆核碼與平台畫面一致才是同一份資料`, 'note')], []];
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
      [C(`匯出 ${now}｜覆核碼 ${s.code}｜${reviewText(s)}`, 'note')], []];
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

  out.push(confirmSheet(b, head, now));

  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'summary.export', targetType: 'org', targetId: orgId, after: { year: b.year, sheets: b.sheets.map((s) => [s.name, s.code]) } });
  const { buffer } = buildWorkbook(out);
  return { buffer, filename: `${b.org.name}_${roc(b.year)}年盤查總表_${now.slice(0, 10).replace(/-/g, '')}.xlsx` };
}
