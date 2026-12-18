// 資料來源探索與知識庫（PRD §6.2、§11）＋佐證文件庫（M05）
import { state, get, post, patch, upload, isGlobalAdmin, h, route, page, inboxTabs, card, table, link, chip, domainChip, ownerChip, fmtTime, fmtDate, action, btn, go, form, formModal, toast, can,
  setQuery, searchBox, select, needOrg, render, note, dl, tabs, userOptions, assetTypeName, evidenceLink, download, showEvidence } from '../core.js';

export function register() {
  route('/sources', sources, { title: '資料來源與追查' });
  route('/sources/search/:id', searchDetail, { title: '來源追查' });
  route('/evidence', evidence, { title: '佐證文件庫' });
  route('/inbox', inbox, { title: '資料收件匣' });
  route('/workbooks', workbooks, { title: '活動數據收集表' });
  route('/workbooks/:n', workbookSheet, { title: '活動數據收集表' });
}

const ST = { open: ['待處理', 'todo'], asking: ['詢問中', 'info'], referred: ['已轉介', 'info'], escalated: ['已移交統籌', 'warn'], found: ['已找到', 'ok'], closed: ['已結案', ''] };
const stChip = (s) => chip(...(ST[s] || [s, '']));
const OUTCOME = { pending: '待回覆', answered: '已回覆', referred: '轉介他人', no_answer: '沒有回應', not_holder: '不是保管者', found: '找到了' };

async function sources(_, qy) {
  const orgId = needOrg();
  const tab = qy.tab || (qy.q || qy.assetId ? 'find' : 'tasks');
  const T = (k, l) => [`#/sources?tab=${k}${qy.assetId ? `&assetId=${qy.assetId}` : ''}`, l];
  let body;
  if (tab === 'find') body = await findTab(orgId, qy);
  else if (tab === 'list') body = await listTab(orgId);
  else if (tab === 'knowledge') body = await knowledgeTab(orgId);
  else if (tab === 'contacts') body = await contactsTab(orgId);
  else body = await tasksTab(orgId, qy);
  return page('資料來源與追查', { intro: '不知道負責單位也能開始：輸入要找的資料，系統列出可能的帳單、設備、合約、系統與去年的經驗；系統建議一律只是「候選」。' },
    tabs([T('tasks', '追查任務'), T('find', '找線索'), T('list', '資料來源'), T('knowledge', '來源知識庫'), T('contacts', '聯絡窗口')], `#/sources?tab=${tab}${qy.assetId ? `&assetId=${qy.assetId}` : ''}`), body);
}

async function tasksTab(orgId, qy) {
  const rows = await get('source-search-tasks', { orgId, all: qy.all ? '1' : '', mine: qy.mine ? '1' : '' });
  return card(null, h('div', { class: 'pf-bar' },
    h('label', { class: 'pf-small' }, h('input', { type: 'checkbox', checked: !!qy.mine, onchange: (e) => setQuery({ mine: e.target.checked ? '1' : '' }) }), ' 只看我的'),
    h('label', { class: 'pf-small' }, h('input', { type: 'checkbox', checked: !!qy.all, onchange: (e) => setQuery({ all: e.target.checked ? '1' : '' }) }), ' 含已結案'),
    h('div', { class: 'grow' }), can('search.write') ? action('＋建立追查', () => newTask(orgId, {})) : null),
  table([{ label: '要找的資料', render: (t) => link(`#/sources/search/${t.id}`, t.keyword) }, { label: '標的', render: (t) => (t.asset_id ? link(`#/assets/${t.asset_id}`, t.asset_name) : '—') },
    { label: '狀態', render: (t) => stChip(t.status) }, { label: '承辦', key: 'assignee_name' }, { label: '統籌', key: 'coordinator_name' }, { label: '詢問次數', key: 'inquiry_count', num: true },
    { label: '截止', key: 'due_date' }, { label: '建立', render: (t) => fmtDate(t.created_at) }], rows, { empty: '沒有追查任務', onRow: (t) => go(`#/sources/search/${t.id}`) }));
}

async function newTask(orgId, init) {
  const [users, assets] = await Promise.all([userOptions(orgId), get('assets', { orgId })]);
  await formModal('建立來源追查', [
    { key: 'keyword', label: '要找的資料（例：柴油、冷媒補充、水費）', required: true, wide: true },
    { key: 'assetId', label: '相關標的', type: 'select', options: assets.map((a) => [a.id, `${a.name}（${assetTypeName(a.asset_type)}）`]) },
    { key: 'description', label: '說明', type: 'textarea', wide: true },
    { key: 'assignee', label: '承辦（預設自己）', type: 'select', options: users }, { key: 'coordinator', label: '統籌人', type: 'select', options: users },
    { key: 'dueDate', label: '截止日', type: 'date' },
  ], init, async (v) => { const r = await post('source-search-tasks', { ...v, orgId }); toast('已建立'); go(`#/sources/search/${r.id}`); }, '建立');
}

function suggestionView(s, { onPickSource } = {}) {
  return h('div', { class: 'pf-cols' },
    card('可能的盤點項目與常見證據（候選）', s.items.length ? s.items.map((i) => h('div', { class: 'pf-note' }, domainChip(i.domain), ' ', h('b', `${i.code} ${i.name}`),
      i.source_hints?.length ? h('div', '常見來源：', i.source_hints.join('、')) : null, i.required_data?.length ? h('div', { class: 'pf-small' }, '需要：', i.required_data.join('、')) : null)) : h('p', { class: 'muted' }, '字典沒有對應項目')),
    card('建議追查路徑', s.path.length ? h('ol', s.path.map((p) => h('li', p.step, ' ', chip('候選', 'info')))) : h('p', { class: 'muted' }, '—')),
    card('本院已有的相關標的', table([{ label: '標的', render: (a) => link(`#/assets/${a.id}`, a.name) }, { label: '面向', render: (a) => domainChip(a.domain) }, { label: '位置', key: 'location' }, { label: '保管者', render: (a) => ownerChip(a.owner_status) }], s.assets, { empty: '沒有' })),
    card('本院已有的資料來源', table([{ label: '來源', key: 'name' }, { label: '類型', key: 'source_type' }, { label: '位置', key: 'location' }, { label: '保管者', render: (x) => ownerChip(x.owner_status) },
      onPickSource ? { label: '', render: (x) => action('就是這個', () => onPickSource(x)) } : null].filter(Boolean), s.sources, { empty: '沒有' })),
    card('相關窗口', table([{ label: '窗口', key: 'name' }, { label: '單位', key: 'unit' }, { label: '關係', key: 'relation' }], s.contacts, { empty: '沒有' })),
    card('來源知識庫（去年怎麼找到的）', table([{ label: '證據', key: 'evidence_kind' }, { label: '在哪裡', key: 'where_found' }, { label: '怎麼找到', key: 'how_found' }, { label: '年度', key: 'year' },
      { label: '可信度', render: (k) => chip(k.confidence === 'verified' ? '已確認' : '候選', k.confidence === 'verified' ? 'ok' : 'info') }, { label: '', render: (k) => (k.own ? '' : chip('他院經驗')) }], s.knowledge, { empty: '還沒有經驗紀錄' })),
    card('相關佐證檔', table([{ label: '檔案', key: 'filename' }, { label: '類型', key: 'kind' }, { label: '上傳', render: (e) => fmtDate(e.uploaded_at) }], s.evidence, { empty: '沒有' })));
}

async function findTab(orgId, qy) {
  const kw = qy.q || '';
  const s = kw ? await get('source-suggest', { orgId, q: kw }) : null;
  return h('div', card(null, h('div', { class: 'pf-bar' }, searchBox(kw, (v) => setQuery({ q: v, tab: 'find' }), '輸入要找的資料，例如：柴油、冷媒、水費、電號'),
    can('search.write') && kw ? action('以此建立追查', () => newTask(orgId, { keyword: kw, assetId: qy.assetId })) : null)),
  s ? suggestionView(s) : note('輸入關鍵字開始找線索。'));
}

async function listTab(orgId) {
  const rows = await get('data-sources', { orgId });
  return card(null, table([{ label: '來源', key: 'name' }, { label: '標的', render: (s) => (s.asset_id ? link(`#/assets/${s.asset_id}?tab=sources`, s.asset_name) : '—') },
    { label: '類型', key: 'source_type' }, { label: '取得', key: 'acquisition' }, { label: '優先序', key: 'priority', num: true }, { label: '位置', key: 'location' },
    { label: '保管者', render: (s) => (s.contacts.length ? s.contacts.map((c) => chip(`${c.name}·${{ candidate: '候選', custodian: '保管者', deputy: '代理', provider: '提供' }[c.relation]}`, c.relation === 'custodian' ? 'ok' : 'info')) : ownerChip(s.owner_status)) }],
  rows, { empty: '沒有資料來源' }));
}

async function knowledgeTab(orgId) {
  const rows = await get('knowledge', { orgId });
  return card(null, h('div', { class: 'pf-bar' }, h('div', { class: 'grow' }), can('search.write') ? action('＋新增經驗', () => formModal('新增來源經驗', [
    { key: 'keyword', label: '關鍵字' }, { key: 'evidenceKind', label: '證據種類（帳單、維修單、油槽量測…）', required: true }, { key: 'whereFound', label: '在哪裡找到' },
    { key: 'howFound', label: '怎麼找到（誰轉介、哪個系統）', type: 'textarea', wide: true }, { key: 'year', label: '年度', type: 'number', default: state.year }], {}, async (v) => {
    await post('knowledge', { ...v, orgId }); toast('已新增'); render(); })) : null),
  table([{ label: '項目', key: 'item_name' }, { label: '關鍵字', key: 'keyword' }, { label: '證據', key: 'evidence_kind' }, { label: '在哪裡', key: 'where_found' }, { label: '怎麼找到', key: 'how_found' },
    { label: '來源', key: 'source_name' }, { label: '年度', key: 'year' }, { label: '可信度', render: (k) => chip(k.confidence === 'verified' ? '已確認' : '候選', k.confidence === 'verified' ? 'ok' : 'info') }], rows, { empty: '還沒有經驗紀錄；追查結案時會自動寫入' }));
}

async function contactsTab(orgId) {
  const rows = await get('contacts', { orgId });
  const edit = (c = {}) => formModal(c.id ? '編輯窗口' : '新增窗口', [{ key: 'name', label: '姓名或單位窗口', required: true }, { key: 'unit', label: '單位' }, { key: 'title', label: '職稱' },
    { key: 'phone', label: '電話' }, { key: 'email', label: 'Email' }, { key: 'note', label: '備註', type: 'textarea', wide: true }], c, async (v) => { await post('contacts', { ...v, id: c.id, orgId }); toast('已儲存'); render(); });
  return card(null, note('聯絡資訊屬個資：沒有「檢視敏感欄位」權限的人只看得到姓名與單位。'), h('div', { class: 'pf-bar' }, h('div', { class: 'grow' }), can('source.write') ? action('＋新增窗口', () => edit()) : null),
    table([{ label: '姓名', key: 'name' }, { label: '單位', key: 'unit' }, { label: '職稱', key: 'title' }, { label: '電話', key: 'phone' }, { label: 'Email', key: 'email' },
      { label: '', render: (c) => (can('source.write') ? action('編輯', () => edit(c)) : '') }], rows, { empty: '沒有窗口' }));
}

async function searchDetail({ id }) {
  const t = await get(`source-search-tasks/${id}`);
  const open = !['found', 'closed'].includes(t.status);
  const w = can('search.write', t.org_id) && open;
  const contacts = w ? await get('contacts', { orgId: t.org_id }) : [];
  const users = w ? await userOptions(t.org_id) : [];
  const ask = () => formModal('記錄一次詢問', [
    { key: 'contactId', label: '詢問對象（既有窗口）', type: 'select', options: contacts.map((c) => [c.id, `${c.name}${c.unit ? `（${c.unit}）` : ''}`]) },
    { key: 'contactName', label: '或直接填對象（單位、姓名）' }, { key: 'channel', label: '方式（電話、公文、Email、當面）' },
    { key: 'question', label: '詢問內容', type: 'textarea', required: true, wide: true }], {}, async (v) => { await post(`source-search-tasks/${id}/inquiries`, v); toast('已記錄'); render(); });
  const answer = (iq) => formModal('記錄回覆', [
    { key: 'outcome', label: '結果', type: 'select', required: true, options: Object.entries(OUTCOME).filter(([k]) => k !== 'pending') },
    { key: 'answer', label: '回覆內容', type: 'textarea', wide: true }, { key: 'referredToName', label: '轉介給（單位、姓名）' }], {}, async (v) => { await post(`inquiries/${iq.id}/answer`, v); toast('已記錄'); render(); });
  const resolve = (pre = {}) => formModal('找到來源', [
    { key: 'sourceName', label: '資料來源名稱', required: !pre.sourceId, default: pre.name }, { key: 'sourceType', label: '類型', type: 'select', required: true, options: [['bill', '帳單'], ['ems', 'EMS'], ['api', 'API'], ['file', '檔案'], ['manual', '人工抄表'], ['document', '文件'], ['system', '院內系統'], ['contract', '契約'], ['record', '紀錄表']] },
    { key: 'location', label: '文件或系統所在位置' }, { key: 'contactName', label: '保管者（姓名或單位窗口）' }, { key: 'contactUnit', label: '保管者單位' },
    { key: 'confirmed', label: '已向本人確認是保管者（未確認就記為候選窗口）', type: 'checkbox' }, { key: 'validFrom', label: '保管生效日', type: 'date' },
    { key: 'howFound', label: '怎麼找到的（寫入知識庫，明年可以直接用）', type: 'textarea', wide: true }], { sourceType: pre.source_type || 'record' }, async (v) => {
    await post(`source-search-tasks/${id}/resolve`, { sourceId: pre.sourceId, source: pre.sourceId ? undefined : { name: v.sourceName, sourceType: v.sourceType, location: v.location },
      contact: v.contactName ? { name: v.contactName, unit: v.contactUnit } : undefined, confirmed: v.confirmed, validFrom: v.validFrom, howFound: v.howFound, whereFound: v.location, evidenceKind: v.sourceType });
    toast('已結案並寫入知識庫'); render();
  }, '結案');
  return page(`追查：${t.keyword}`, { crumbs: [['#/sources', '資料來源與追查'], t.keyword] },
    card(null, dl([['狀態', stChip(t.status)], ['標的', t.asset_id ? link(`#/assets/${t.asset_id}`, '開啟標的') : '—'], ['說明', t.description], ['截止', t.due_date], ['建立', fmtTime(t.created_at)]]),
      w ? h('div', { class: 'pf-actions' }, action('記錄詢問', ask, 'primary'), action('找到了', () => resolve()),
        action('移交統籌人', () => formModal('移交統籌人協調', [{ key: 'coordinator', label: '統籌人', type: 'select', options: users, required: true }, { key: 'note', label: '說明', type: 'textarea', wide: true }], {},
          async (v) => { await post(`source-search-tasks/${id}/escalate`, v); toast('已移交'); render(); }, '移交')),
        action('結案（找不到／不需要）', () => formModal('結案', [{ key: 'note', label: '原因', required: true, wide: true }], {}, async (v) => { await post(`source-search-tasks/${id}/close`, v); render(); }, '結案'), 'ghost')) : null),
    card('詢問與轉介紀錄', t.inquiries.length ? h('ul', { class: 'pf-timeline' }, t.inquiries.map((iq) => h('li', h('time', `${fmtTime(iq.asked_at)}｜${iq.actor_name || ''}${iq.channel ? `｜${iq.channel}` : ''}`),
      h('div', `問 ${iq.contact_name || '窗口'}：${iq.question}`), iq.answered_at ? h('div', chip(OUTCOME[iq.outcome], iq.outcome === 'found' ? 'ok' : 'info'), ' ', iq.answer || '', iq.referred_to_name ? `（轉介：${iq.referred_to_name}）` : '') :
        w ? action('記錄回覆', () => answer(iq)) : chip('待回覆', 'todo')))) : h('p', { class: 'muted' }, '還沒有詢問紀錄')),
    h('h2', '線索'), suggestionView(t.suggestions, w ? { onPickSource: (s) => resolve({ sourceId: s.id, name: s.name, source_type: s.source_type }) } : {}));
}

// ── 佐證文件庫 ──
const CONF = { public: ['公開', ''], internal: ['內部', 'info'], restricted: ['限閱', 'warn'], secret: ['機密', 'alert'] };
async function evidence(_, qy) {
  const orgId = needOrg();
  const [rows, assets] = await Promise.all([get('evidence', { orgId, q: qy.q, assetId: qy.assetId }), get('assets', { orgId })]);
  const assetOpts = assets.map((a) => [a.id, `${a.name}（${assetTypeName(a.asset_type)}）`]);
  return page('佐證文件庫', { crumbs: [['#/inbox', '資料收件匣']], intro: '原始檔以內容雜湊保存，寫入後不可覆寫；每次下載都會留紀錄。' },
    inboxTabs('#/evidence'),
    can('obs.write') ? card(null, h('p', '要上傳檔案，請到 ', link('#/inbox', '資料收件匣'), '（可一次拖放多個檔案）。上傳後在收件匣辨識電費單、匯入或歸到標的，檔案都會出現在這裡。')) : null,
    card(null, h('div', { class: 'pf-bar' }, searchBox(qy.q || '', (v) => setQuery({ q: v }), '搜尋檔名、種類、說明')),
      table([{ label: '檔案', render: (e) => (e.canOpen ? evidenceLink(e) : h('span', e.filename, ' ', chip('無權開啟'))) },
        { label: '種類', key: 'kind' }, { label: '機敏', render: (e) => chip(...(CONF[e.confidentiality] || [e.confidentiality])) }, { label: '標的', render: (e) => (e.asset_id ? link(`#/assets/${e.asset_id}`, e.asset_name) : '—') },
        { label: '被引用', render: (e) => `${e.obs_count} 筆觀測` }, { label: '大小', render: (e) => `${Math.round(e.size / 1024)} KB` }, { label: '雜湊', render: (e) => h('span', { class: 'pf-mono', title: e.sha256 }, e.sha256.slice(0, 12)) },
        { label: '上傳', render: (e) => `${e.uploaded_by_name || ''} ${fmtDate(e.uploaded_at)}` },
        { label: '', render: (e) => (isGlobalAdmin() && can('obs.write', e.org_id) && e.canOpen && /pdf|image/.test(e.mime || '') && !e.obs_count && (!e.kind || /電費|收件匣/.test(e.kind)) ? link(`#/imports?tab=ocr&ev=${e.id}`, '辨識') : '') },
        { label: '', render: (e) => (can('obs.write', e.org_id) ? action('編輯', () => formModal('調整佐證', [{ key: 'confidentiality', label: '機敏等級', type: 'select', required: true, options: Object.entries(CONF).map(([k, [l]]) => [k, l]) },
          { key: 'kind', label: '種類' }, { key: 'assetId', label: '對應標的', type: 'select', options: assetOpts }, { key: 'note', label: '說明' }],
          { ...e, assetId: e.asset_id || '' }, async (v) => { await patch(`evidence/${e.id}`, { ...v, assetId: v.assetId || null }); toast('已更新'); render(); })) : '') }], rows, { empty: '沒有佐證' })));
}

// ── 資料收件匣：一次丟多個檔案進來，只收不解析；之後再整理進系統 ──
const INB = { pending: ['待整理', 'todo'], done: ['已整理', 'ok'], skipped: ['不需整理', ''] };
let inbLog = []; // 上傳結果在清單重新整理後仍留在畫面上（換院所就清掉）
const INB_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.heic,.xlsx,.xls,.ods,.csv,.docx,.doc,.pptx,.ppt,.txt,.md,.json,.zip';
async function inbox(_, qy) {
  const orgId = needOrg();
  const status = qy.status || 'pending';
  const rows = await get('inbox', { orgId, status: status === 'all' ? undefined : status });
  const noteIn = h('input', { type: 'text', placeholder: '這批是什麼（選填）：例如「802 2025 年電費單」「803 冷氣維修單」', 'aria-label': '這批檔案的說明' });
  const fileIn = h('input', { type: 'file', multiple: true, accept: INB_ACCEPT, class: 'pf-hidden', onchange: (e) => send([...e.target.files]) });
  if (inbLog.org !== orgId) { inbLog = []; inbLog.org = orgId; }
  const log = h('ul', { class: 'pf-inbox-log' }, inbLog.map(([t, c]) => h('li', { class: c }, t)));
  let busy = false;
  async function send(files) {
    if (busy || !files.length) return;
    busy = true; drop.classList.add('busy');
    const batch = `inb_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    let ok = 0; let dup = 0; let bad = 0;
    for (const [i, f] of files.entries()) {
      const li = h('li', `${i + 1}／${files.length}　${f.name}　上傳中…`); log.prepend(li);
      try {
        const r = await upload('inbox', { orgId, note: noteIn.value.trim() || undefined, batch }, f);
        const x = r.files[0] || {};
        if (x.error) { bad++; li.textContent = `✕ ${f.name}：${x.error}`; li.className = 'err'; }
        else if (x.duplicate && x.queued) { ok++; li.textContent = `✓ ${f.name}（系統已有同一份檔案，直接放進收件匣）`; }
        else if (x.duplicate) { dup++; li.textContent = `＝ ${f.name}：同一份檔案已在收件匣（${INB[x.status]?.[0] || x.status}）`; }
        else { ok++; li.textContent = `✓ ${f.name}`; }
      } catch (e) { bad++; li.textContent = `✕ ${f.name}：${e.message}`; li.className = 'err'; }
    }
    busy = false; drop.classList.remove('busy'); fileIn.value = '';
    const keep = [...log.children].map((li) => [li.textContent, li.className]); inbLog = Object.assign(keep.slice(0, 50), { org: orgId });
    toast(`收下 ${ok} 個檔案${dup ? `，${dup} 個重複` : ''}${bad ? `，${bad} 個失敗` : ''}`, bad ? 'warn' : 'ok');
    if (ok || dup) setTimeout(render, 600);
  }
  const drop = h('div', { class: 'pf-drop', tabindex: '0', role: 'button', 'aria-label': '選擇或拖放檔案',
    onclick: () => fileIn.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } },
    ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); send([...e.dataTransfer.files]); } },
  h('b', '把檔案拖到這裡，或點一下選檔案'), h('span', { class: 'muted' }, '可一次選多個：PDF、照片、Excel、Word、PowerPoint、CSV、ZIP；每個檔案上限 25 MB'));
  // 收件匣是唯一的上傳入口：依檔案類型直接處理（辨識電費單、匯入、歸到標的），處理完自動標「已整理」
  const isDoc = (e) => /pdf|image/.test(e.mime || '') || /\.(pdf|png|jpe?g|webp)$/i.test(e.filename);
  const isSheet = (e) => /\.(xlsx|csv)$/i.test(e.filename);
  let assetsCache = null;
  const fileTo = async (e) => {
    assetsCache = assetsCache || await get('assets', { orgId });
    await formModal('歸到標的', [{ key: 'assetId', label: '對應標的', type: 'select', required: true, options: assetsCache.map((a) => [a.id, `${a.name}（${assetTypeName(a.asset_type)}）`]), wide: true },
      { key: 'kind', label: '種類（電費單、維修單、銘牌照片…）', required: true }, { key: 'confidentiality', label: '機敏等級', type: 'select', required: true, options: Object.entries(CONF).map(([k, [l]]) => [k, l]) },
      { key: 'note', label: '說明' }], { confidentiality: 'internal' }, async (v) => {
      await patch(`evidence/${e.id}`, { assetId: v.assetId, kind: v.kind, confidentiality: v.confidentiality, note: v.note || undefined });
      await post(`inbox/${e.id}/processed`, { result: `歸到「${assetsCache.find((a) => a.id === v.assetId)?.name || v.assetId}」（${v.kind}）` });
      toast('已歸檔'); render();
    });
  };
  const importAs = (e, kind) => async () => { const r = await post('import-jobs/from-evidence', { evidenceId: e.id, kind }); go(`#/imports/${r.id}`); };
  const processActions = (e) => [
    isDoc(e) ? link(`#/imports?tab=ocr&ev=${e.id}`, '辨識電費單') : null,
    isSheet(e) ? action('匯入觀測值', importAs(e, 'observations')) : null,
    isSheet(e) ? action('匯入標的', importAs(e, 'assets')) : null,
    /\.xlsx$/i.test(e.filename) ? action('匯入收集表', async () => { const r = await post(`collect-workbooks/${e.id}/import`, { orgId }); toast(`已匯入收集表：新增 ${r.created || 0} 筆`); window.dispatchEvent(new Event('pf:workbooks-changed')); render(); }) : null,
    action('歸到標的', () => fileTo(e)),
  ].filter(Boolean);
  const mark = (e, st) => formModal(st === 'done' ? '標記為已整理' : '標記為不需整理', [{ key: 'result', label: st === 'done' ? '整理結果（匯入了什麼、到哪裡）' : '不需整理的原因', required: true, wide: true, type: 'textarea' },
    ...(st === 'done' ? [{ key: 'kind', label: '佐證種類（選填，例：電費單、盤查報告書）' }] : [])], {}, async (v) => { await post(`inbox/${e.id}/status`, { status: st, ...v }); toast('已更新'); render(); });
  const counts = Object.fromEntries(Object.keys(INB).map((k) => [k, null]));
  // 院方只管上傳；整理歸檔由平台做（辨識內容、轉成數據、掛到對應標的）。手動處理選單只給平台管理員
  const staff = isGlobalAdmin();
  const menu = (e) => h('details', { class: 'pf-menu' }, h('summary', '處理 ▾'), h('div', { class: 'pf-menu-list' },
    ...processActions(e), action('已整理', () => mark(e, 'done'), 'ghost'), action('不需整理', () => mark(e, 'skipped'), 'ghost')));
  return page('資料收件匣', { intro: '所有檔案都從這裡上傳，不用分類、不用填表，一次可以拖放很多個。上傳後由平台整理歸檔：電費單、水費單、油單會轉成每月數據，設備照片、申報書會掛到對應的設備或項目。整理完狀態會變成「已整理」，並寫明放到哪裡；需要院方確認的會在「整理結果」說明。上傳的檔案同時就在佐證文件庫裡。' },
    inboxTabs('#/inbox'),
    can('obs.write') ? card('上傳到收件匣', h('div', { class: 'pf-inbox-note' }, h('label', '這批檔案的說明', noteIn)), drop, fileIn, log) : null,
    card(null, tabs([['#/inbox?status=pending', staff ? '待整理' : '整理中'], ['#/inbox?status=done', '已整理'], ['#/inbox?status=skipped', '不需整理'], ['#/inbox?status=all', '全部']], `#/inbox?status=${status}`),
      table([{ label: '檔案', render: (e) => evidenceLink(e) },
        { label: '說明', render: (e) => e.inbox_note || '—' }, { label: '狀態', render: (e) => (!staff && e.inbox_status === 'pending' ? chip('整理中', 'todo') : chip(...(INB[e.inbox_status] || [e.inbox_status, '']))) },
        { label: '整理結果', render: (e) => (e.inbox_result ? h('span', { title: `${e.done_by_name || ''} ${fmtDate(e.inbox_done_at)}` }, e.inbox_result) : '—') },
        { label: '大小', num: true, render: (e) => `${Math.max(1, Math.round(e.size / 1024)).toLocaleString('zh-TW')} KB` },
        { label: '上傳', render: (e) => `${e.uploaded_by_name || ''} ${fmtDate(e.uploaded_at)}` },
        staff ? { label: '', render: (e) => (!can('obs.write', e.org_id) ? '' : e.inbox_status === 'pending' ? menu(e)
          : action('改回待整理', async () => { await post(`inbox/${e.id}/status`, { status: 'pending' }); toast('已改回待整理'); render(); }, 'ghost')) } : null].filter(Boolean),
      rows, { empty: status === 'pending' ? (staff ? '目前沒有待整理的檔案' : '目前沒有整理中的檔案') : '沒有檔案' })));
}

// ── 活動數據收集表：院方彙整的多頁籤 Excel（用電量、用水量、柴油、公務車、冷媒、滅火器…）──
let wbLast = null; // 最近一次匯入結果（換院所清掉）
async function workbooks() {
  const orgId = needOrg();
  if (wbLast?.org !== orgId) wbLast = null;
  const rows = await get('collect-workbooks', { orgId });
  const summary = (r) => h('ul', { class: 'pf-small' }, [
    h('li', `${r.year - 1911} 年：新增 ${r.created || 0} 筆月數值${r.new_version ? `、更新 ${r.new_version} 筆` : ''}${r.duplicate ? `、${r.duplicate} 筆系統已有（只補上佐證連結）` : ''}`),
    h('li', `附圖 ${r.images} 張存成佐證；設備清冊 ${r.devices} 台`),
    ...(r.skipped || []).map((t) => h('li', { class: 'pf-err' }, `未匯入：${t}`))]);
  // A、B 等拆檔視為同一份收集表：頁籤合併，列在左邊導覽列「活動數據收集表」底下
  const sheets = rows.length ? await get('collect-workbooks/sheets', { orgId }) : [];
  return page('活動數據收集表', { crumbs: [['#/inbox', '資料收件匣']], intro: '院方彙整的 Excel（拆成多個檔也合成一份），各頁籤列在下方，點了看內容與附圖。上傳後逐月數值寫進系統（待檢核，不會直接改動已核定的數字）、附圖存成佐證；匯出總表的頁籤與欄位跟原檔相同，資料格換成系統裡的最新值，不帶附圖。' },
    inboxTabs('#/workbooks'),
    card(`頁籤（${sheets.length}）`, rows.length && (can('export.download') || can('view.internal')) ? h('div', { class: 'pf-bar' }, btn('📥 匯出總表 xlsx', () => download('exports/collect-workbook', { orgId }), 'primary')) : null, sheets.length ? h('ol', { class: 'pf-xl-index' }, sheets.map((sh, i) => h('li', link(`#/workbooks/${i + 1}`, sh.name), sh.images ? h('span', { class: 'muted pf-small' }, ` 附圖 ${sh.images} 張`) : null)))
      : h('p', { class: 'muted' }, '還沒有上傳收集表')),
    card('原始檔', table([
      { label: '檔案', render: (e) => evidenceLink(e) },
      { label: '大小', render: (e) => `${(e.size / 1048576).toFixed(1)} MB` },
      { label: '上傳', render: (e) => fmtDate(e.uploaded_at) },
      { label: '', render: (e) => h('div', { class: 'pf-actions' },
        can('obs.write') ? action('重新匯入', async () => { const r = await post(`collect-workbooks/${e.id}/import`, { orgId }); wbLast = { org: orgId, name: e.filename, r }; toast('已重新匯入'); window.dispatchEvent(new Event('pf:workbooks-changed')); render(); }) : null) }],
      rows.slice().sort((x, y) => x.filename.localeCompare(y.filename)), { empty: '還沒有上傳收集表' })),
    can('obs.write') ? card('上傳收集表', h('p', '收集表 Excel 請上傳到 ', link('#/inbox', '資料收件匣'), '，再按該檔案的「匯入收集表」。'), wbLast ? h('div', h('p', h('b', wbLast.name)), summary(wbLast.r)) : null) : null);
}

// 收集表單一頁籤（左邊導覽列「活動數據收集表」底下的子項目）：用系統的表格呈現系統裡的資料，不是照搬 Excel 格子
const QS = { pending_validation: ['待檢核', 'todo'], valid: ['通過', 'ok'], warning: ['有警示', 'warn'], invalid: ['未通過', 'alert'] };
const numTxt = (v) => (v == null ? '' : Number(v).toLocaleString('zh-TW', { maximumFractionDigits: 3 }));
const ownerTxt = (a) => (a?.owner ? `保管者：${a.owner.display_name}${a.owner.unit ? `（${a.owner.unit}）` : ''}` : '尚未指派保管者');
const assetHead = (a, label, owner = true) => h('div', { class: 'pf-wb-head' }, h('b', label), a ? h('div', { class: 'pf-small muted' }, link(`#/assets/${a.id}`, a.name), owner ? [h('br'), ownerTxt(a)] : null) : h('div', { class: 'pf-small pf-err' }, '系統裡找不到對應標的'));
async function openObs(c, label, ym) {
  const d = await get(`observations/${c.obsId}`);
  const evs = (d.evidence || []).filter((e) => !/\.xlsx$/i.test(e.filename));
  if (!evs.length) { toast('這筆沒有附圖佐證', 'warn'); return; }
  const hit = evs.find((e) => (e.filename || '').includes(ym)) || evs[0];
  showEvidence(evs.map((e) => ({ ...e, note: e.filename })), hit.id);
  void label;
}
function valueCell(c, label, ym) {
  if (!c) return h('span', { class: 'muted' }, '—');
  return btn(numTxt(c.value), () => openObs(c, label, ym), `pf-linkbtn${c.status === 'invalid' ? ' bad' : ''}`, { title: `${label}｜${c.period[0]}～${c.period[1]}${c.note ? `\n${c.note}` : ''}\n點開看佐證` });
}
// 檢核狀態、推估、保管者：整張表一起講，不每格都掛標籤
function statusLine(d) {
  const cells = d.rows.flatMap((r) => Object.values(r.cells).filter(Boolean));
  const by = {}; for (const c of cells) by[c.status] = (by[c.status] || 0) + 1;
  const est = cells.filter((c) => c.state === 'estimated').length;
  const owners = [...new Set(d.columns.map((c) => ownerTxt(c.asset)))];
  return h('div', { class: 'pf-bar pf-small' }, `共 ${cells.length} 筆：`, Object.entries(by).map(([k, n]) => chip(`${(QS[k] || [k])[0]} ${n}`, (QS[k] || [])[1] || '')),
    est ? chip(`推估值 ${est}`, 'info') : null, owners.length === 1 ? h('span', { class: 'muted' }, owners[0]) : null);
}
const sameOwner = (d) => new Set(d.columns.map((c) => c.asset?.owner?.display_name || '')).size === 1;
function sheetMonthly(d) {
  const roc = d.year - 1911;
  const sum = (k) => d.rows.reduce((n, r) => n + (r.cells[k]?.value || 0), 0);
  const unit = d.columns[0]?.unit === 'kWh' ? '度' : d.columns[0]?.unit === 'm3' ? '度（m³）' : d.columns[0]?.unit === 'L' ? '公升' : d.columns[0]?.unit;
  const one = sameOwner(d);
  const cols = [{ label: '月份', render: (r) => h('span', { class: 'pf-nowrap' }, r.label) }, ...d.columns.map((c) => ({ label: assetHead(c.asset, c.label, !one), num: true, render: (r) => (r.total ? h('b', numTxt(sum(c.key))) : valueCell(r.cells[c.key], c.label, `${roc}年${r.month}月`)) }))];
  if (d.columns.length > 1) cols.push({ label: '當月合計', num: true, render: (r) => h('b', numTxt(r.total ? d.columns.reduce((n, c) => n + sum(c.key), 0) : d.columns.reduce((n, c) => n + (r.cells[c.key]?.value || 0), 0)) || '—') });
  return card(`${d.year - 1911} 年逐月數值（單位：${unit}）`, statusLine(d), h('p', { class: 'pf-small muted' }, '數值來自系統的觀測值（院方匯入後的最新版本），點數字開右側佐證。'),
    table(cols, [...d.rows, { label: '全年合計', total: true, cells: {} }]),
    d.columns.some((c) => c.note || c.location) ? h('ul', { class: 'pf-small muted' }, d.columns.filter((c) => c.note || c.location).map((c) => h('li', `${c.label}：${[c.location, c.note].filter(Boolean).join('；')}`))) : null);
}
function sheetByRow(d) {
  const roc = d.year - 1911;
  const cols = [{ label: '車號', render: (c) => h('div', { class: 'pf-wb-head' }, h('b', { class: 'pf-nowrap' }, c.label), c.note ? h('div', { class: 'pf-small muted' }, c.note) : null) }, { label: '油品', render: (c) => chip(c.fuel === 'diesel' ? '柴油' : '汽油', c.fuel === 'diesel' ? 'warn' : 'info') },
    ...d.rows.map((r) => ({ label: `${r.month}月`, num: true, render: (c) => (r.cells[c.key] ? valueCell(r.cells[c.key], c.label, `${roc}年${r.month}月`) : '') })),
    { label: '全年', num: true, render: (c) => h('b', numTxt(d.rows.reduce((n, r) => n + (r.cells[c.key]?.value || 0), 0))) }];
  const tot = (f) => d.columns.filter((c) => c.fuel === f).reduce((n, c) => n + d.rows.reduce((m, r) => m + (r.cells[c.key]?.value || 0), 0), 0);
  const groups = [...new Map(d.columns.filter((c) => c.asset).map((c) => [c.asset.id, c.asset])).values()];
  return card(`${roc} 年每車每月加油量（公升）`, statusLine(d), h('p', { class: 'pf-small' }, `全年合計：汽油 ${numTxt(tot('gasoline'))} 公升、柴油 ${numTxt(tot('diesel'))} 公升。系統標的：`,
    groups.map((a, i) => [i ? '、' : '', link(`#/assets/${a.id}`, a.name)])), h('p', { class: 'pf-small muted' }, '點數字開右側佐證。'), table(cols, d.columns));
}
function sheetDevices(d) {
  return d.groups.map((g) => {
    const keys = [...new Set(g.rows.flatMap((r) => Object.keys(r)))].filter((k) => g.rows.some((r) => r[k] !== '' && r[k] != null));
    const n = g.rows.reduce((m, r) => m + (Number(r.數量) || 1), 0);
    return card(null, h('div', { class: 'pf-bar' }, assetHead(g.asset, `${g.asset.name}（${g.rows.length} 筆、共 ${n} 台）`)),
      h('div', { class: 'pf-wb-wide' }, table(keys.map((k) => ({ label: k, num: typeof g.rows.find((r) => r[k] != null && r[k] !== '')?.[k] === 'number', render: (r) => (typeof r[k] === 'number' ? numTxt(r[k]) : r[k] ?? '') })), g.rows)));
  });
}
// 附圖：用平台既有的右側抽屜看（點了右邊直接開），不在頁面上鋪縮圖
function sheetGallery(d) {
  if (!d.evidence.length) return null;
  const list = d.evidence.map((x) => ({ ...x, filename: x.note || x.filename }));
  const open = (id) => showEvidence(list, id);
  const bar = h('div', { class: 'pf-bar' }, btn(`📎 看附圖佐證（${list.length} 張）`, () => open(list[0].id), d.kind === 'gallery' ? 'primary' : ''),
    h('span', { class: 'muted pf-small' }, '院方附在這一頁的圖片，已存成系統佐證；點了在右邊開啟'));
  if (d.kind !== 'gallery') return card(null, bar);
  return card(`附圖佐證（${list.length}）`, bar, table([
    { label: '附圖', render: (e) => h('a', { href: `/api/v1/evidence/${e.id}/file`, onclick: (ev) => { ev.preventDefault(); open(e.id); } }, e.filename) },
    { label: '系統標的', render: (e) => (e.assetId ? link(`#/assets/${e.assetId}`, e.assetName) : '—') }], list));
}
async function workbookSheet({ n }) {
  const orgId = needOrg();
  const sheets = await get('collect-workbooks/sheets', { orgId });
  const sh = sheets[Number(n) - 1];
  if (!sh) return page('活動數據收集表', { crumbs: [['#/inbox', '資料收件匣'], ['#/workbooks', '活動數據收集表']] }, card('', h('p', { class: 'muted' }, '找不到這個頁籤，可能已重新上傳收集表')));
  const d = await get('collect-workbooks/sheet', { orgId, name: sh.name });
  const head = card(null, h('p', d.title), d.sourceLine ? h('p', { class: 'pf-small muted' }, d.sourceLine) : null,
    h('p', { class: 'pf-small muted' }, '院方原檔：', evidenceLink({ id: d.file.id, filename: d.file.filename })));
  const body = d.kind === 'monthly' ? [sheetMonthly(d), sheetGallery(d)]
    : d.kind === 'monthly-by-row' ? [sheetByRow(d), sheetGallery(d)]
    : d.kind === 'devices' ? [...sheetDevices(d), sheetGallery(d)]
    : d.kind === 'gallery' ? [sheetGallery(d)]
    : d.kind === 'text' ? [card('填表說明', h('ul', { class: 'pf-wb-text' }, d.lines.map((l) => h('li', l)))),
        d.table?.rows.length ? card('各頁籤對應的排放源與提供單位', table(d.table.head.map((k) => ({ label: k, render: (r) => {
          const i = sheets.findIndex((x) => x.name === String(r[k]).trim());
          return k === '工作表' && i >= 0 ? link(`#/workbooks/${i + 1}`, r[k]) : String(r[k] ?? '');
        } })), d.table.rows)) : null]
    : [card('院方這一頁還沒有填資料', h('p', '原檔這一頁是空白的，系統裡也還沒有這類數值。這一頁要收的資料：'),
        d.fields.length ? h('ul', d.fields.map((f) => h('li', f))) : null,
        d.assets.length ? h('div', h('p', '系統裡對應的標的：'), h('ul', d.assets.map((a) => h('li', link(`#/assets/${a.id}`, a.name), ' ', h('span', { class: 'muted pf-small' }, ownerTxt(a))))))
          : h('p', { class: 'muted pf-small' }, '系統裡還沒有對應的標的。'))];
  return page(sh.name, { crumbs: [['#/inbox', '資料收件匣'], ['#/workbooks', '活動數據收集表']], intro: d.intro || undefined,
    actions: can('export.download') || can('view.internal') ? [btn('📥 下載這個頁籤 xlsx', () => download('exports/collect-workbook', { orgId, sheets: sh.name }))] : [] }, head, ...body);
}
