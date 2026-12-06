// 看板、院所盤點與院所設定的入口（2026-12-06 依權責重整左欄）
// 院所盤點、戰情看板設定、院所基本資料、營運數據沿用原本的畫面（public/app.js），以 iframe 嵌入；
// 那支程式只認院所帳號綁定的院所（session.hid），所以上方選的院所要跟帳號的院所一致才嵌得進來。
import { state, get, h, route, page, card, table, link, chip, domainChip, fmtDate, note, can, btn } from '../core.js';

const org = () => state.me.orgs.find((o) => o.id === state.orgId);

export function register() {
  route('/', () => { history.replaceState(null, '', '#/board'); return board(); }, { title: '戰情看板' });
  route('/board', board, { title: '戰情看板' });
  route('/board/settings', () => legacy('戰情看板設定', 'board'), { title: '戰情看板設定' });
  route('/inventory', (_, qy) => legacy('院所盤點', 'inv', qy.sec), { title: '院所盤點' });
  route('/org/profile', () => legacy('院所基本資料', 'one', 'tree:profile'), { title: '院所基本資料' });
  route('/org/operations', () => legacy('營運數據', 'one', 'tree:dom:activity'), { title: '營運數據' });
  route('/mine', mine, { title: '我負責的項目' });
}

function frame(src, title) {
  return h('iframe', { class: 'pf-embed', src, title, loading: 'lazy' });
}

async function board() {
  const o = org();
  if (!o || o.kind === 'group') return page('戰情看板', {}, note('請在上方選擇院所。'));
  const url = `https://crinhealthcare.org/${o.code}/`;
  return page(`戰情看板｜${o.name}`, { actions: [btn('另開視窗 ↗', () => window.open(url, '_blank', 'noopener'), 'ghost')] },
    frame(url, `${o.name}戰情看板`));
}

function legacy(title, mode, sec) {
  const o = org();
  if (!state.me.legacyHid) return page(title, {}, note('這一頁要用院所的帳號開啟（系統管理員帳號沒有綁定院所）。'));
  if (o?.code !== state.me.legacyHid) return page(title, {}, note(`你的帳號屬於 ${state.me.orgs.find((x) => x.code === state.me.legacyHid)?.name || state.me.legacyHid}，請在上方切換到該院所。`));
  const qs = new URLSearchParams({ embed: mode, ...(sec ? { sec } : {}) });
  return page(title, {}, frame(`/?${qs}`, title));
}

async function mine() {
  const orgId = state.orgId;
  const rows = orgId ? await get('assets', { orgId, mine: '1', limit: 300 }) : [];
  const next = (a) => (can('obs.write') ? link(`#/collect/${a.id}`, '登錄數據') : '');
  return page('我負責的項目', { intro: '指派給你保管的設備、電號與油槽。點「登錄數據」填這個月的數字、上傳單據。' },
    card(null, table([
      { label: '面向', render: (a) => domainChip(a.domain) },
      { label: '項目', render: (a) => link(`#/assets/${a.id}`, a.name) },
      { label: '位置', render: (a) => [a.building_name, a.location].filter(Boolean).join(' ') || '—' },
      { label: '最近登錄', render: (a) => (a.last_obs_at ? fmtDate(a.last_obs_at) : chip('還沒有資料', 'todo')) },
      { label: '', render: next },
    ], rows, { empty: '目前沒有指派給你的項目。請院所的盤點承辦在「院所盤點」把你設為保管者。' })));
}
