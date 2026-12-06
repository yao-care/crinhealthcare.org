// 我的工作台（PRD §7.1）＋成果回饋中心（PRD §7.4、M12）
import { state, get, post, patch, h, route, page, card, table, link, chip, domainChip, workChip, ownerChip, applicChip, fmtPeriod, fmtTime, fmtDate,
  action, formModal, userOptions, toast, can, setQuery, searchBox, select, needOrg, render, note, btn, go } from '../core.js';

export function register() {
  route('/todo', workbench, { title: '我的待辦' });
  route('/feedback', feedback, { title: '我的盤點成果與引用' });
}

async function workbench() {
  const orgId = state.orgId;
  const year = state.year;
  const [tasks, searches, cases] = await Promise.all([get('tasks', { mine: '1' }), get('source-search-tasks', { mine: '1' }), get('discrepancy-cases', { mine: '1' })]);
  const counts = can('decision.review') ? await get('workbench', { orgId }).catch(() => ({})) : {};
  const todo = [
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
