// 我的工作台（PRD §7.1）＋成果回饋中心（PRD §7.4、M12）
import { state, get, post, patch, h, route, page, card, table, link, chip, domainChip, workChip, ownerChip, applicChip, fmtPeriod, fmtTime, fmtDate,
  action, formModal, userOptions, toast, can, setQuery, searchBox, select, needOrg, render, note, btn, go, modal } from '../core.js';

export function register() {
  route('/todo', workbench, { title: '我的待辦' });
  route('/feedback', feedback, { title: '我的盤點成果與引用' });
  route('/confirm', confirmPage, { title: '數字確認' });
}

async function workbench() {
  const orgId = state.orgId;
  const year = state.year;
  const [tasks, searches, cases, invites] = await Promise.all([get('tasks', { mine: '1' }), get('source-search-tasks', { mine: '1' }), get('discrepancy-cases', { mine: '1' }),
    get('summary-invites/mine').catch(() => [])]);
  const waiting = invites.filter((x) => x.status === 'pending');
  const counts = can('decision.review') ? await get('workbench', { orgId }).catch(() => ({})) : {};
  const todo = [
    ...(waiting.length ? [{ kind: '數字確認', title: `${waiting.length} 頁盤查數字等你確認`, href: '#/confirm' }] : []),
    ...(counts.pendingReview ? [{ kind: '待審核', title: `${counts.pendingReview} 筆採用值等你審核`, href: '#/quality/review' }] : []),
    ...tasks.map((t) => ({ kind: '待辦', title: t.title, due: t.due_date, href: t.target_type === 'case' ? `#/quality/cases/${t.target_id}` : t.link || '#/todo', id: t.id, task: true })),
    ...searches.map((s) => ({ kind: '來源追查', title: `${s.keyword}${s.asset_name ? `（${s.asset_name}）` : ''}`, due: s.due_date, href: `#/sources/search/${s.id}` })),
    ...cases.map((c) => ({ kind: '差異案件', title: c.summary, due: c.due_date, href: `#/quality/cases/${c.id}`, overdue: c.overdueDays })),
  ];
  const todoTable = table([
    { label: '類型', render: (t) => chip(t.kind, t.kind === '差異案件' ? 'alert' : 'info') },
    { label: '內容', render: (t) => link(t.href, t.title) },
    { label: '截止', render: (t) => (t.overdue ? chip(`逾期 ${t.overdue} 天`, 'alert') : t.due || '—') },
    { label: '', render: (t) => (t.task ? action('完成', async () => { await patch(`tasks/${t.id}`, { status: 'done' }); toast('已完成'); render(); }) : '') },
  ], todo, { empty: '目前沒有指派給你的工作' });

  return page('我的待辦', { intro: `${state.me.orgs.find((o) => o.id === orgId)?.name || ''}｜${year} 年度` }, card(null, todoTable));
}

function nextStep(a) {
  if (a.applicability === 'undetermined') return link(`#/assets/${a.id}`, '判定適用性');
  if (a.applicability === 'not_applicable') return applicChip('not_applicable');
  if (!a.source_count) return link(`#/sources?assetId=${a.id}`, '尋找線索');
  if (!a.obs_count) return link(`#/collect/${a.id}`, '登錄數據');
  if (a.open_cases) return link(`#/quality/cases?assetId=${a.id}`, '處理差異');
  if (['to_review', 'collecting', 'to_validate'].includes(a.work_status)) return link('#/quality/runs', '執行檢核');
  if (a.work_status === 'returned') return link(`#/assets/${a.id}`, '補件');
  return workChip(a.work_status);
}

async function batchAssign(assets) {
  const orgId = needOrg();
  const opts = await userOptions(orgId);
  await formModal('批次派工', [
    { key: 'assignee', label: '指派給', type: 'select', options: opts, required: true },
    { key: 'domain', label: '只派這個面向', type: 'select', options: ['oil', 'water', 'electricity', 'gas'].map((d) => [d, state.meta.domains[d].name]) },
    { key: 'workStatus', label: '只派這個進度', type: 'select', options: Object.entries(state.meta.workStatus) },
    { key: 'title', label: '工作內容', required: true, default: '補齊本期資料', wide: true },
    { key: 'dueDate', label: '截止日', type: 'date' },
  ], {}, async (v) => {
    const pick = assets.filter((a) => (!v.domain || a.domain === v.domain) && (!v.workStatus || a.work_status === v.workStatus));
    if (!pick.length) throw new Error('沒有符合條件的標的');
    await post('tasks/batch', { items: pick.map((a) => ({ orgId, kind: 'asset_work', targetType: 'asset', targetId: a.id, title: `${v.title}：${a.name}`, assignee: v.assignee, dueDate: v.dueDate, link: `#/assets/${a.id}` })) });
    toast(`已派工 ${pick.length} 項`);
  }, '派工');
}

async function feedback(_, qy) {
  const mine = qy.scope !== 'org';
  const rows = await get('usage-links', mine ? { mine: '1' } : { orgId: state.orgId });
  const STATUS = state.meta.usageStatus;
  return page('盤點成果與引用', { intro: '你提供或維護的資料，實際被哪些報告與管理工作採用。候選用途不算在這裡，只列實際引用。' },
    h('nav', { class: 'pf-tabs' }, h('a', { href: '#/feedback', class: mine ? 'on' : '' }, '我提供的資料'), h('a', { href: '#/feedback?scope=org', class: mine ? '' : 'on' }, '本院全部')),
    h('div', { class: 'pf-tiles' }, h('div', { class: 'pf-tile' }, h('b', String(rows.length)), h('span', '項成果')),
      h('div', { class: 'pf-tile' }, h('b', String(rows.reduce((s, r) => s + r.facts, 0))), h('span', '筆採用值被引用'))),
    table([
      { label: '成果', render: (r) => (r.report_case_id ? link(`#/reports/${r.report_case_id}`, r.usage_name) : r.usage_name) },
      { label: '模板', render: (r) => r.template_name || '—' },
      { label: '年度', key: 'year' },
      { label: '狀態', render: (r) => chip(STATUS[r.status] || r.status, r.status === 'published' ? 'ok' : 'info') },
      { label: '引用指標', render: (r) => r.indicators.join('、') || '（佐證清單／品質摘要）' },
      { label: '涉及標的', render: (r) => r.assets.slice(0, 5).join('、') + (r.assets.length > 5 ? ` 等 ${r.assets.length} 項` : '') },
      { label: '引用時間', render: (r) => fmtTime(r.used_at) },
    ], rows, { empty: '目前還沒有成果引用你的資料。資料經審核、定版後被報告引用，就會出現在這裡。' }));
}

// ── 數字確認：承辦邀請你確認的盤查數字。下載這幾頁 Excel 核對，無誤按〔同意〕，有錯按〔退回〕寫明哪裡不對 ──
async function confirmPage() {
  const list = await get('summary-invites/mine');
  const pending = list.filter((x) => x.status === 'pending');
  const done = list.filter((x) => x.status !== 'pending');
  const groups = new Map();
  for (const x of pending) { const k = `${x.orgId}|${x.year}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const decide = async (xs, decision) => {
    let note = '';
    if (decision === 'return') {
      const t = h('textarea', { rows: 3, placeholder: '例：3 月加油單少一張 25 公升' });
      const ok = await modal(`退回 ${xs.length} 頁`, h('div', h('p', '請寫明哪裡不對，會通知邀請你的承辦。'), t), { okText: '退回', onOk: () => (t.value.trim() ? true : (toast('請寫明哪裡不對', 'err'), false)) });
      if (!ok) return; note = t.value.trim();
    }
    await post('summary-invites/review', { ids: xs.map((x) => x.id), decision, note, codes: Object.fromEntries(xs.map((x) => [x.id, x.code])) });
    toast(decision === 'approve' ? `已同意 ${xs.length} 頁` : `已退回 ${xs.length} 頁`); render();
  };
  const cards = [...groups.values()].map((xs) => {
    const { orgId, orgName, year } = xs[0];
    const href = `/api/v1/orgs/${orgId}/ghg-summary.xlsx?${new URLSearchParams({ year: String(year), sheets: xs.map((x) => x.sheet).join(',') })}`;
    return card(`${orgName}｜${year - 1911} 年盤查數字`,
      h('div', { class: 'pf-bar' }, h('a', { class: 'i-btnlink primary', href, target: '_blank', rel: 'noopener' }, `下載這 ${xs.length} 頁（Excel）`), h('div', { class: 'grow' }),
        action(`全部同意（${xs.length} 頁）`, () => decide(xs, 'approve'), 'primary'), action('全部退回', () => decide(xs, 'return'), 'danger')),
      table([
        { label: '頁籤', render: (x) => x.sheet },
        { label: '筆數', render: (x) => String(x.records ?? ''), num: true },
        { label: '覆核碼', render: (x) => x.code || '—' },
        { label: '邀請', render: (x) => `${x.by}・${fmtDate(x.at)}${x.note ? `：${x.note}` : ''}` },
        { label: '', render: (x) => h('div', { class: 'pf-bar' }, action('同意', () => decide([x], 'approve')), action('退回', () => decide([x], 'return'), 'danger')) },
      ], xs));
  });
  const ST = { approved: ['已同意', 'ok'], returned: ['退回', 'alert'] };
  return page('數字確認', { intro: '承辦邀請你確認的盤查數字。下載 Excel 核對（紙本每頁上方的覆核碼要跟這裡一致），無誤按〔同意〕；有錯按〔退回〕並寫明哪裡不對。確認只記錄結果，不會改動數值。' },
    cards.length ? cards : card(null, note('目前沒有等你確認的盤查數字。')),
    done.length ? card('已處理', table([
      { label: '院所', render: (x) => x.orgName }, { label: '年度', render: (x) => `${x.year - 1911} 年` }, { label: '頁籤', render: (x) => x.sheet },
      { label: '結果', render: (x) => chip(...(ST[x.status] || [x.status, ''])) }, { label: '時間', render: (x) => fmtTime(x.decidedAt) }, { label: '意見', render: (x) => x.decisionNote || '' },
    ], done)) : null);
}
