// M05 來源與證據庫（PRD §17 第 3 點）：內容雜湊命名、寫入後不可覆寫、機敏分級、下載留稽核。
import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { q, insert, update, newId, nowIso, audit, sha256 } from './db.js';
import { config } from '../config.js';
import { assertCan, can, orgsFor } from './authz.js';
import { bad, notFound, HttpError } from './util.js';

// 白名單型態（副檔名＋magic bytes 雙重檢查）
const TYPES = {
  pdf: { mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  png: { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  jpg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] }, jpeg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  webp: { mime: 'image/webp', magic: [0x52, 0x49, 0x46, 0x46] }, heic: { mime: 'image/heic' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: [0x50, 0x4b, 0x03, 0x04] },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04] },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', magic: [0x50, 0x4b, 0x03, 0x04] },
  csv: { mime: 'text/csv', text: true }, txt: { mime: 'text/plain', text: true }, json: { mime: 'application/json', text: true },
  // 收件匣常見的舊版 Office 與壓縮檔（OLE 複合文件／ZIP）
  xls: { mime: 'application/vnd.ms-excel', magic: [0xd0, 0xcf, 0x11, 0xe0] }, doc: { mime: 'application/msword', magic: [0xd0, 0xcf, 0x11, 0xe0] },
  ppt: { mime: 'application/vnd.ms-powerpoint', magic: [0xd0, 0xcf, 0x11, 0xe0] },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: [0x50, 0x4b, 0x03, 0x04] },
  zip: { mime: 'application/zip', magic: [0x50, 0x4b, 0x03, 0x04] }, md: { mime: 'text/markdown', text: true },
};
export const MAX_BYTES = Number(process.env.EVIDENCE_MAX_BYTES || 25 * 1024 * 1024);

function ext(name) { return String(name || '').toLowerCase().split('.').pop(); }

export function checkFile(filename, data) {
  const e = ext(filename); const t = TYPES[e];
  if (!t) throw bad(`不接受 .${e} 檔（可上傳 PDF、圖片、Excel、ODS、CSV、Word、PowerPoint、ZIP）`);
  if (data.length > MAX_BYTES) throw new HttpError(413, `檔案超過 ${Math.round(MAX_BYTES / 1048576)} MB`);
  if (!data.length) throw bad('檔案是空的');
  if (t.magic && !t.magic.every((b, i) => data[i] === b)) throw bad('檔案內容與副檔名不符');
  if (t.text && data.subarray(0, 4096).includes(0)) throw bad('文字檔含二進位內容');
  // 病毒檢查：主機有 clamdscan 時由 scanHook 執行（見 docs 維運手冊）；這裡擋最常見的可執行檔
  const head = data.subarray(0, 2).toString('latin1');
  if (head === 'MZ' || data.subarray(0, 4).toString('latin1') === '\x7fELF') throw bad('不接受可執行檔');
  return t.mime;
}

const dirFor = (orgId) => join(config.uploadsDir, 'platform', orgId.replace(/[^a-zA-Z0-9_-]/g, ''), 'evidence');

// ── 病毒掃描：主機有 clamd（ClamAV 常駐服務）就用 INSTREAM 掃描；沒有就標「未掃描」，不擋上傳 ──
export function clamdSocket() {
  return [process.env.CLAMD_SOCKET, '/var/run/clamav/clamd.ctl', '/run/clamav/clamd.ctl', '/var/run/clamd.scan/clamd.sock'].filter(Boolean).find((p) => existsSync(p)) || null;
}
export function scanBuffer(data, socketPath = clamdSocket()) {
  if (!socketPath) return Promise.resolve({ status: 'not_scanned', detail: '主機未安裝 ClamAV（clamd）' });
  return new Promise((resolve) => {
    const sock = createConnection(socketPath);
    let reply = '';
    const done = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(30000, () => done({ status: 'error', detail: '掃描逾時' }));
    sock.on('error', (e) => done({ status: 'error', detail: e.message }));
    sock.on('data', (d) => { reply += d.toString('utf8'); });
    sock.on('end', () => {
      const r = reply.replace(/\0/g, '').trim();
      if (/:\s*OK$/.test(r)) done({ status: 'clean', detail: r });
      else if (/FOUND$/.test(r)) done({ status: 'infected', detail: r.replace(/^stream:\s*/, '') });
      else done({ status: 'error', detail: r || '沒有回應' });
    });
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < data.length; i += 65536) {
        const chunk = data.subarray(i, i + 65536);
        const len = Buffer.alloc(4); len.writeUInt32BE(chunk.length); sock.write(len); sock.write(chunk);
      }
      sock.end(Buffer.alloc(4));
    });
  });
}

// 佐證只能掛在同一院所的標的
function assertOwnAsset(orgId, assetId) {
  if (assetId && !q.get('SELECT 1 FROM assets WHERE id = ? AND org_id = ?', assetId, orgId)) throw bad('標的不屬於這個院所');
}

export async function storeEvidence(ctx, { orgId, filename, data, confidentiality = 'internal', kind, sourceId, assetId, note }, { skipCheck = false } = {}) {
  if (!skipCheck) assertCan(ctx, 'obs.write', orgId);
  const mime = checkFile(filename, data);
  if (!['public', 'internal', 'restricted', 'secret'].includes(confidentiality)) throw bad('機敏等級不正確');
  assertOwnAsset(orgId, assetId);
  const hash = sha256(data);
  const dup = q.get('SELECT * FROM evidence_files WHERE org_id = ? AND sha256 = ?', orgId, hash);
  if (dup) return { id: dup.id, duplicate: true, sha256: hash };
  const scan = await scanBuffer(data);
  if (scan.status === 'infected') {
    audit({ actor: ctx?.userId || 'system', actorName: ctx?.name, orgId, action: 'evidence.virus_blocked', targetType: 'evidence', after: { filename, sha256: hash, detail: scan.detail } });
    throw new HttpError(422, `檔案未通過病毒掃描（${scan.detail}），已拒絕上傳`);
  }
  const dir = dirFor(orgId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const key = join(dir, hash);
  try { await access(key); } catch { await writeFile(key, data, { flag: 'wx', mode: 0o400 }); }
  const id = newId('ev');
  insert('evidence_files', { id, org_id: orgId, sha256: hash, mime, size: data.length, filename: String(filename).slice(0, 200), storage_key: key,
    confidentiality, kind: kind || null, source_id: sourceId || null, asset_id: assetId || null, note: note || null, uploaded_by: ctx?.userId || 'system', uploaded_at: nowIso(),
    scan_status: scan.status, scan_detail: scan.detail || null });
  audit({ actor: ctx?.userId || 'system', actorName: ctx?.name, orgId, action: 'evidence.upload', targetType: 'evidence', targetId: id, after: { filename, sha256: hash, confidentiality } });
  return { id, sha256: hash, scan: scan.status };
}

// 機敏等級對權限：public/internal → view.evidence；restricted → 再加 view.sensitive；secret → 只有稽核與核准者
export function canOpen(ctx, ev) {
  if (!can(ctx, 'view.evidence', ev.org_id)) return false;
  if (ev.confidentiality === 'restricted') return can(ctx, 'view.sensitive', ev.org_id);
  if (ev.confidentiality === 'secret') return can(ctx, 'audit.read', ev.org_id) || can(ctx, 'report.approve', ev.org_id);
  return true;
}

export async function readEvidence(ctx, id, { ip } = {}) {
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', id); if (!ev) throw notFound('佐證');
  if (!canOpen(ctx, ev)) throw new HttpError(403, '你沒有開啟此佐證的權限', { action: 'view.evidence' });
  const data = await readFile(ev.storage_key);
  if (sha256(data) !== ev.sha256) throw new HttpError(500, '檔案雜湊不符，可能遭竄改，請通知系統管理員');
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'evidence.download', targetType: 'evidence', targetId: id, ip });
  return { ev, data };
}

export function listEvidence(ctx, f = {}) {
  const orgIds = f.orgId ? [f.orgId] : orgsFor(ctx, 'view.internal');
  if (!orgIds.length) return [];
  const where = [`e.org_id IN (${orgIds.map(() => '?').join(',')})`]; const p = [...orgIds];
  if (f.assetId) { where.push('(e.asset_id = ? OR e.id IN (SELECT oe.evidence_id FROM observation_evidence oe JOIN observations o ON o.id = oe.observation_id WHERE o.asset_id = ?))'); p.push(f.assetId, f.assetId); }
  if (f.sourceId) { where.push('e.source_id = ?'); p.push(f.sourceId); }
  if (f.q) { where.push('(e.filename LIKE ? OR e.note LIKE ? OR e.kind LIKE ?)'); const s = `%${f.q}%`; p.push(s, s, s); }
  return q.all(`SELECT e.id, e.org_id, e.sha256, e.mime, e.size, e.filename, e.confidentiality, e.kind, e.source_id, e.asset_id, e.note, e.uploaded_at, e.scan_status, e.scan_detail,
      u.display_name AS uploaded_by_name, a.name AS asset_name,
      (SELECT COUNT(*) FROM observation_evidence oe WHERE oe.evidence_id = e.id) AS obs_count
    FROM evidence_files e LEFT JOIN users u ON u.id = e.uploaded_by LEFT JOIN assets a ON a.id = e.asset_id
    WHERE ${where.join(' AND ')} ORDER BY e.uploaded_at DESC LIMIT 500`, ...p)
    .map((e) => ({ ...e, canOpen: canOpen(ctx, e) }));
}

export function updateEvidenceMeta(ctx, id, { confidentiality, note, kind, assetId, sourceId }) {
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', id); if (!ev) throw notFound('佐證');
  assertCan(ctx, 'obs.write', ev.org_id);
  const patch = {};
  if (confidentiality) { if (!['public', 'internal', 'restricted', 'secret'].includes(confidentiality)) throw bad('機敏等級不正確'); patch.confidentiality = confidentiality; }
  if (note !== undefined) patch.note = note; if (kind !== undefined) patch.kind = kind;
  if (assetId !== undefined) { assertOwnAsset(ev.org_id, assetId); patch.asset_id = assetId || null; } if (sourceId !== undefined) patch.source_id = sourceId || null;
  update('evidence_files', id, patch);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'evidence.meta', targetType: 'evidence', targetId: id, before: ev, after: patch });
}

export function linkEvidence(observationId, evidenceId, page) {
  if (!q.get('SELECT 1 FROM observation_evidence WHERE observation_id = ? AND evidence_id = ?', observationId, evidenceId)) {
    insert('observation_evidence', { observation_id: observationId, evidence_id: evidenceId, page: page || null });
  }
}

// 驗證全部檔案雜湊（維運：定期跑）
export async function verifyAllEvidence() {
  const bad = [];
  for (const ev of q.all('SELECT id, storage_key, sha256 FROM evidence_files')) {
    try { if (sha256(await readFile(ev.storage_key)) !== ev.sha256) bad.push({ id: ev.id, problem: 'hash_mismatch' }); }
    catch { bad.push({ id: ev.id, problem: 'missing' }); }
  }
  return { checked: q.get('SELECT COUNT(*) n FROM evidence_files').n, bad };
}

// ── 線上預覽：PDF 逐頁轉成 PNG（主機的 pdftoppm），圖片原樣。畫面右側抽屜與「用電量表」匯出共用 ──
// 預覽檔快取在佐證檔旁的 preview/<雜湊>/，同一份檔案只轉一次；原始檔仍以雜湊驗證後才轉。
const PREVIEW_MAX_PAGES = 20;
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const previewable = (mime) => mime === 'application/pdf' || IMAGE_MIME.has(mime);

async function pdfPages(ev, data) {
  const { readdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  const { execFile } = await import('node:child_process');
  const dir = join(dirname(dirname(ev.storage_key)), 'preview', ev.sha256);
  const list = async () => (await readdir(dir).catch(() => [])).filter((f) => /^p-\d+\.png$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  let files = await list();
  if (!files.length) {
    await mkdir(dir, { recursive: true });
    const src = join(dir, 'src.pdf'); await writeFile(src, data);
    await new Promise((resolve, reject) => execFile(process.env.PDFTOPPM_PATH || 'pdftoppm', ['-r', '150', '-png', '-l', String(PREVIEW_MAX_PAGES), src, join(dir, 'p')], { timeout: 60000 },
      (err) => (err ? reject(new HttpError(500, err.code === 'ENOENT' ? '主機沒有安裝 PDF 轉圖工具（pdftoppm），無法預覽' : `PDF 轉圖失敗：${err.message}`)) : resolve())));
    const { rm } = await import('node:fs/promises'); await rm(src, { force: true });
    files = await list();
  }
  return files.map((f) => join(dir, f));
}

// 回 { ev, pages: [{ mime, path? , data? }] }；不能預覽的型態 pages 為空
export async function evidencePages(ctx, id, { ip, audited = true } = {}) {
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', id); if (!ev) throw notFound('佐證');
  if (!canOpen(ctx, ev)) throw new HttpError(403, '你沒有開啟此佐證的權限', { action: 'view.evidence' });
  if (!previewable(ev.mime)) return { ev, pages: [] };
  const data = await readFile(ev.storage_key);
  if (sha256(data) !== ev.sha256) throw new HttpError(500, '檔案雜湊不符，可能遭竄改，請通知系統管理員');
  if (audited) audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'evidence.preview', targetType: 'evidence', targetId: id, ip });
  if (IMAGE_MIME.has(ev.mime)) return { ev, pages: [{ mime: ev.mime, data }] };
  return { ev, pages: (await pdfPages(ev, data)).map((path) => ({ mime: 'image/png', path })) };
}

export async function evidencePageImage(ctx, id, page) {
  const { ev, pages } = await evidencePages(ctx, id, { audited: false });
  const p = pages[Number(page) - 1]; if (!p) throw notFound('預覽頁');
  return { ev, mime: p.mime, data: p.data || await readFile(p.path) };
}

export function evidenceInfo(ctx, id) {
  const ev = q.get(`SELECT e.id, e.org_id, e.filename, e.mime, e.size, e.sha256, e.kind, e.note, e.confidentiality, e.uploaded_at, u.display_name AS uploaded_by_name
    FROM evidence_files e LEFT JOIN users u ON u.id = e.uploaded_by WHERE e.id = ?`, id);
  if (!ev) throw notFound('佐證');
  if (!canOpen(ctx, ev)) throw new HttpError(403, '你沒有開啟此佐證的權限', { action: 'view.evidence' });
  return ev;
}

// ── Excel 佐證線上看：逐頁籤回儲存格（公式格給 Excel 存的計算值）＋該頁籤內嵌的圖片清單 ──
const XLSX_MIME = new Set(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
export const isWorkbook = (ev) => XLSX_MIME.has(ev.mime) || /\.xlsx$/i.test(ev.filename || '');
const wbCache = new Map(); // 同一份檔案短時間內重複開（切頁籤、載圖）不必每次解壓
async function workbookParts(ev) {
  const hit = wbCache.get(ev.sha256); if (hit) return hit;
  const data = await readFile(ev.storage_key);
  if (sha256(data) !== ev.sha256) throw new HttpError(500, '檔案雜湊不符，可能遭竄改，請通知系統管理員');
  const { readWorkbook, parseRef } = await import('../xlsx.js');
  const { workbookImages } = await import('./collect-workbook.js');
  const { sheets } = readWorkbook(data);
  const images = workbookImages(data);
  const out = { sheets: [], images };
  for (const [name, sh] of sheets) {
    let maxR = 0; let maxC = 0;
    const cells = [];
    for (const [ref, v] of sh.cells) { const { col, row } = parseRef(ref); if (row > 400 || col > 40) continue; maxR = Math.max(maxR, row); maxC = Math.max(maxC, col); cells.push([row, col, v]); }
    const grid = Array.from({ length: maxR }, () => Array(maxC).fill(''));
    for (const [r, c, v] of cells) { const n = Number(v); grid[r - 1][c - 1] = v !== '' && Number.isFinite(n) && !/^0\d/.test(v) ? Math.round(n * 10000) / 10000 : v; }
    out.sheets.push({ name, rows: grid, images: images.filter((i) => i.sheet === name).map((i, k) => ({ n: images.indexOf(i), caption: i.caption, no: k + 1 })) });
  }
  wbCache.set(ev.sha256, out); if (wbCache.size > 3) wbCache.delete(wbCache.keys().next().value);
  return out;
}
export async function evidenceSheets(ctx, id, { ip, audited = true } = {}) {
  const ev = evidenceInfo(ctx, id);
  const full = q.get('SELECT * FROM evidence_files WHERE id = ?', id);
  if (!isWorkbook(full)) throw bad('這個檔案不是 Excel（.xlsx）');
  const { sheets } = await workbookParts(full);
  if (audited) audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'evidence.preview', targetType: 'evidence', targetId: id, ip });
  return { ...ev, sheets };
}
export async function evidenceSheetImage(ctx, id, n) {
  evidenceInfo(ctx, id);
  const full = q.get('SELECT * FROM evidence_files WHERE id = ?', id);
  const { images } = await workbookParts(full);
  const im = images[Number(n)]; if (!im) throw notFound('圖片');
  return { mime: `image/${im.ext}`, data: im.data };
}
