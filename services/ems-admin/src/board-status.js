// 給用戶的狀態看板（Izuna）讀的兩支唯讀端點。
//
//   GET /status.json  要鑰匙。近 28 天的「填報院次」，只有彙總數字
//   GET /health.json  公開。平台資料庫讀不讀得到、每日備份有沒有成功
//
// 填報院次＝每天有幾家院所的資料被更新，逐日相加（同一家一天只算一次）。
// 不用「筆數」：匯入一份活頁簿就是幾百筆，筆數反映的是檔案大小，不是有沒有人在用。
// 全部從既有的 audit_events 算，不新增任何紀錄；回應不含院所、帳號、內容。
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { q } from './platform/db.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const WINDOW = 28;
const LABEL = '填報院次';

const taipeiDay = (ms) => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);
const taipeiIso = (ms) => `${new Date(ms + 8 * HOUR).toISOString().slice(0, 19)}+08:00`;

// 算「填報」的動作：盤點標的、觀測值、佐證檔、院所資料、匯入。登入、帳號、下載、檢視、報表、系統工作都不算。
const FILING = `(e.action GLOB 'observation.*' OR e.action GLOB 'asset.*' OR e.action GLOB 'source.*' OR e.action GLOB 'building.*'
  OR e.action GLOB 'site.*' OR e.action GLOB 'measure.*' OR e.action GLOB 'ghg_sheet.*'
  OR e.action IN ('org.profile','evidence.upload','evidence.meta','inbox.receive','inbox.status','saving_year.save',
    'ghg.significance','import.commit','import.ghg_sheets','collect_workbook.import'))`;

export function filingStatus(now = Date.now()) {
  const days = Array.from({ length: WINDOW * 2 }, (_, i) => taipeiDay(now - (WINDOW * 2 - i) * DAY));
  const from = new Date(`${days[0]}T00:00:00+08:00`).toISOString();
  const to = new Date(`${taipeiDay(now)}T00:00:00+08:00`).toISOString();
  // actor 對得到 users ＝有登入身分；排程、種子、CLI 的 actor 是固定字串，JOIN 就排除了。
  // 系統管理員（維護者自己）、示範院所與示範帳號不算。
  const rows = q.all(`SELECT date(e.at, '+8 hours') AS day, COUNT(DISTINCT e.org_id) AS n
    FROM audit_events e JOIN users u ON u.id = e.actor JOIN organizations o ON o.id = e.org_id
    WHERE e.at >= ? AND e.at < ? AND ${FILING}
      AND o.code NOT LIKE 'demo%' AND u.username NOT LIKE 'demo%'
      AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.user_id = u.id AND g.role = 'sysadmin')
    GROUP BY day`, from, to);
  const counts = new Map(rows.map((r) => [r.day, r.n]));
  const series = days.map((d) => [d, counts.get(d) || 0]);
  const sum = (list) => list.reduce((t, [, n]) => t + n, 0);
  // 平台上線未滿 56 天時前期不完整，拿來比會變成假的成長，所以不給
  const first = q.get('SELECT MIN(at) AS at FROM audit_events')?.at;
  const hasPrevious = !!first && first < from;
  return {
    label: LABEL,
    value: sum(series.slice(WINDOW)),
    ...(hasPrevious ? { previous: sum(series.slice(0, WINDOW)) } : {}),
    days: series,
    updated: taipeiIso(now),
  };
}

// 備份每天一次；超過 36 小時沒有新的成功＝漏跑，也算失敗
const BACKUP_MAX_AGE = 36 * HOUR;

export function healthStatus(now = Date.now()) {
  const good = "json_extract(after, '$.ok') = 1";
  const last = q.get(`SELECT ${good} AS ok FROM audit_events WHERE action = 'backup.create' ORDER BY seq DESC LIMIT 1`);
  const lastOk = q.get(`SELECT at FROM audit_events WHERE action = 'backup.create' AND ${good} ORDER BY seq DESC LIMIT 1`)?.at;
  return {
    ok: true, updated: taipeiIso(now), max_age_hours: 0,
    jobs: [{
      name: '平台資料庫備份',
      ok: !!last?.ok && now - Date.parse(lastOk) <= BACKUP_MAX_AGE,
      ...(lastOk ? { last_ok: taipeiIso(Date.parse(lastOk)) } : {}),
    }],
  };
}

// 每次請求都重讀，換鑰匙不必重啟；讀不到或是空的回 null
function readKey() {
  try { return readFileSync(process.env.IZUNA_KEY_FILE || '/root/.config/izuna/number-key', 'utf8').trim() || null; } catch { return null; }
}
const sha256 = (s) => createHash('sha256').update(s).digest();

// 處理掉就回 true，不是這兩支就回 false
export function handleBoardStatus({ req, res, pathname, json }) {
  if (req.method !== 'GET' || (pathname !== '/status.json' && pathname !== '/health.json')) return false;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (pathname === '/health.json') return json(res, 200, healthStatus());
    const key = readKey();
    if (!key) return json(res, 503, { error: 'unavailable' });
    // 先雜湊再比：長度一定相同，timingSafeEqual 不會丟例外，也不洩漏鑰匙長度
    if (!timingSafeEqual(sha256(req.headers.authorization || ''), sha256(`Bearer ${key}`))) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, filingStatus());
  } catch (e) {
    console.error('[ems-admin] board-status', e.message);
    return json(res, 503, pathname === '/health.json' ? { ok: false, updated: taipeiIso(Date.now()), max_age_hours: 0 } : { error: 'unavailable' });
  }
}
