// HTTP 伺服器：登入 / 讀取 / 儲存 API + 靜態前端。Node 內建 http，無框架。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';
import { config, originAllowed } from './config.js';
import { login } from './accounts.js';
import { signToken, setSessionCookie, clearSessionCookie, readSession } from './auth.js';
import { validateHospital } from './schema.js';
import { readHospital, saveHospital, hospitalExists, historyFor } from './repo.js';
import { deployStatus } from './deploy.js';
import { hospitalSpec } from './spec.js';
import { handleAudit } from './audit-routes.js';
import { handleInventory } from './inventory-routes.js';
import { handlePlatform } from './platform/routes.js';
import { handleBoardStatus } from './board-status.js';

const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
};

const json = (res, code, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
  return true;   // 給路由分派判斷「這條已經處理掉了」（見 /api/audit 那一段）
};

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('payload_too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad_json')); } });
    req.on('error', reject);
  });
}

const staticCache = new Map();
async function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const full = normalize(join(PUB, p));
  if (!full.startsWith(PUB)) { res.writeHead(403); return res.end('forbidden'); }
  try {
    // 記憶體快取，檔案一改（mtime 變）就重讀：public/ 存檔即上線的行為不變，但高並行時不用每次讀檔
    const st = statSync(full);
    if (!st.isFile()) throw new Error('not file');
    let hit = staticCache.get(full);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) { hit = { mtimeMs: st.mtimeMs, size: st.size, buf: await readFile(full) }; staticCache.set(full, hit); }
    const buf = hit.buf;
    // 瀏覽器端一律不快取，確保使用者永遠拿到最新表單程式
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('not found'); }
}

async function serveFile(res, full) {
  try {
    const buf = await readFile(full);
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('not found'); }
  return true;
}

// 對「改變狀態」的請求做同源/Origin 檢查（SameSite=Strict 之外再加一層 CSRF 防護）
function originOk(req) {
  const o = req.headers.origin;
  if (!o) return true; // 同源請求常無 Origin
  return originAllowed(o);
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    // ── 健康檢查 ──
    if (req.method === 'GET' && pathname === '/healthz') return json(res, 200, { ok: true, ts: Date.now() });
    // ── 狀態看板讀的彙總數字與備份狀態（唯讀）──
    if (handleBoardStatus({ req, res, pathname, json })) return;
    if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }

    // ── 登入 ──
    if (req.method === 'POST' && pathname === '/api/login') {
      if (!originOk(req)) return json(res, 403, { ok: false, error: 'bad_origin' });
      const { username, password, remember, totp } = await readBody(req);
      if (!username || !password) return json(res, 400, { ok: false, error: 'missing' });
      const r = login(String(username), String(password), { remember: remember === true, totp });
      if (!r.ok) return json(res, r.code === 'totp_required' ? 200 : 401, { ok: false, error: r.code, retryMs: r.retryMs });
      setSessionCookie(res, signToken(r.session, { ttlMs: r.ttlMs }), { ttlMs: r.ttlMs });
      return json(res, 200, { ok: true, hid: r.session.hid, name: r.session.name, expiresAt: Date.now() + r.ttlMs, mustChange: !!r.mustChange, platform: !!r.session.uid });
    }

    if (req.method === 'POST' && pathname === '/api/logout') {
      clearSessionCookie(res);
      return json(res, 200, { ok: true });
    }

    // ── 平台 /api/v1/*：自己判斷登入與權限（含少數公開路由，例如外部推送、OpenAPI）──
    if (pathname.startsWith('/api/v1/')) {
      const handled = await handlePlatform({ req, res, sess: readSession(req), pathname, json, readBody, originOk });
      if (handled) return handled;
    }

    // ── 平台前端 /p/ ──
    if (req.method === 'GET' && (pathname === '/p' || pathname === '/p/')) return serveFile(res, join(PUB, 'p', 'index.html'));

    // ── 貼紙落地頁：不需登入即可載入頁面（頁面自己再打 API，未登入時顯示登入框）──
    if (req.method === 'GET' && /^\/s\/[^/]+\/?$/.test(pathname)) return serveFile(res, join(PUB, 's.html'));

    // ── 以下皆需登入 ──
    const sess = readSession(req);
    if (pathname.startsWith('/api/')) {
      if (!sess) return json(res, 401, { ok: false, error: 'unauthorized' });

      if (req.method === 'GET' && pathname === '/api/me') {
        return json(res, 200, { ok: true, username: sess.sub, hid: sess.hid, name: sess.name, platform: !!sess.uid });
      }
      // 舊入口（健檢、盤點、看板維護）以院所為單位：個人帳號沒有對應單一院所時不開放
      if (!sess.hid) return json(res, 403, { ok: false, error: 'no_hospital_scope', message: '此帳號沒有舊版填報的院所範圍，請改用平台 /p/' });

      // ── 電力健檢填報（公文附件一／三）──
      // 這一整組走的是主機本地儲存（audit-store），與下面看板那組的 REPO_DIR 完全分開。
      if (pathname.startsWith('/api/audit')) {
        const handled = await handleAudit({ req, res, sess, pathname, json, readBody, originOk });
        if (handled) return handled;
      }

      // ── 能源盤點（貼紙點位＋三類填報），同樣走主機本地儲存 ──
      if (pathname === '/api/inv' || pathname.startsWith('/api/inv/')) {
        const handled = await handleInventory({ req, res, sess, pathname, json, readBody, originOk });
        if (handled) return handled;
      }

      // 部署狀態：輪詢某 commit 的 GitHub Pages 部署是否完成、看板頁是否活著
      if (req.method === 'GET' && pathname === '/api/deploy') {
        const sha = new URL(req.url, 'http://x').searchParams.get('commit') || '';
        try { const st = await deployStatus(sha, sess.hid); return json(res, 200, { ok: true, ...st }); }
        catch (e) { return json(res, 200, { ok: true, phase: 'unknown', detail: String(e.message || e) }); }
      }

      // 表單規格（由 zod schema 推導）：前端據此長欄位，JSON 沒有的鍵也長得出來
      if (req.method === 'GET' && pathname === '/api/schema') {
        return json(res, 200, { ok: true, spec: hospitalSpec });
      }

      // 送出紀錄：讓院方隨時看得到「上次送出是什麼時候、有沒有成功」
      if (req.method === 'GET' && pathname === '/api/history') {
        try { return json(res, 200, { ok: true, items: await historyFor(sess.hid) }); }
        catch (e) { return json(res, 200, { ok: true, items: [], error: String(e.message || e) }); }
      }

      // 讀取自家院所現況
      if (req.method === 'GET' && pathname === '/api/hospital') {
        if (!(await hospitalExists(sess.hid))) return json(res, 404, { ok: false, error: 'hospital_not_found' });
        const data = await readHospital(sess.hid);
        return json(res, 200, { ok: true, hospitalId: sess.hid, data });
      }

      // 儲存自家院所（送出即 push）
      if (req.method === 'POST' && pathname === '/api/hospital') {
        if (!originOk(req)) return json(res, 403, { ok: false, error: 'bad_origin' });
        const body = await readBody(req, 4 * 1024 * 1024);
        const data = body?.data;
        if (!data || typeof data !== 'object') return json(res, 400, { ok: false, error: 'missing_data' });
        const v = validateHospital(data);
        if (!v.ok) return json(res, 422, { ok: false, error: 'validation', details: v.errors });
        try {
          const r = await saveHospital(sess.hid, data, { who: sess.name || sess.sub });
          return json(res, 200, { ok: true, ...r });
        } catch (e) {
          return json(res, 500, { ok: false, error: 'save_failed', message: String(e.message || e) });
        }
      }

      return json(res, 404, { ok: false, error: 'not_found' });
    }

    // ── 靜態前端 ──
    if (req.method === 'GET') return serveStatic(req, res);
    res.writeHead(405); res.end('method not allowed');
  } catch (e) {
    const msg = String(e.message || e);
    const code = msg === 'payload_too_large' ? 413 : msg === 'bad_json' ? 400 : 500;
    json(res, code, { ok: false, error: msg });
  }
});

export function stop() { return new Promise((r) => server.close(r)); }

export function start() {
  server.listen(config.httpPort, '0.0.0.0', () => {
    console.log(`[ems-admin] listening on 0.0.0.0:${config.httpPort} · repo=${config.repoDir}`);
  });
}
