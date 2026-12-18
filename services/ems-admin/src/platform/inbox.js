// 資料收件匣：後台一次上傳多個檔案，只負責收下（雜湊保存、留稽核），不解析。
// 之後由人或 AI 逐一整理進系統，整理完標「已整理」並寫下做了什麼。檔案本身就是佐證（evidence_files），整理時可直接連到觀測值。
import { q, update, newId, nowIso, audit } from './db.js';
import { assertCan, orgsFor } from './authz.js';
import { bad, notFound } from './util.js';
import { storeEvidence } from './evidence.js';

export const INBOX_KIND = '收件匣';
export const INBOX_STATUS = { pending: '待整理', done: '已整理', skipped: '不需整理' };

// files：[{ filename, data }]；回每個檔案的結果（重複檔會掛回這一批，不會再存一份）
export async function receive(ctx, { orgId, files, note, batch, confidentiality = 'internal' }) {
  assertCan(ctx, 'obs.write', orgId);
  if (!files?.length) throw bad('沒有檔案');
  // 畫面逐檔上傳時帶同一個批次代碼，同一次拖進來的檔案歸在一起
  if (!batch || !/^inb_[a-z0-9]{6,40}$/.test(batch)) batch = newId('inb');
  const out = [];
  for (const f of files) {
    try {
      const r = await storeEvidence(ctx, { orgId, filename: f.filename, data: f.data, confidentiality, kind: INBOX_KIND, note: note || null });
      const ev = q.get('SELECT inbox_status FROM evidence_files WHERE id = ?', r.id);
      // 已整理過的同一份檔案不再丟回待整理
      // queued：這次才放進收件匣（含系統裡已有、但還沒進過收件匣的同一份檔案，例如之前匯入時存的佐證）
      const queued = !r.duplicate || !ev.inbox_status;
      if (queued) update('evidence_files', r.id, { inbox_status: 'pending', inbox_batch: batch, inbox_note: note || null });
      out.push({ filename: f.filename, id: r.id, duplicate: !!r.duplicate, queued, status: queued ? 'pending' : ev.inbox_status });
    } catch (e) { out.push({ filename: f.filename, error: e.message }); }
  }
  audit({ actor: ctx.userId, actorName: ctx.name, orgId, action: 'inbox.receive', targetType: 'inbox', targetId: batch, after: { note, files: out.map((x) => ({ filename: x.filename, id: x.id, error: x.error })) } });
  return { batch, files: out, saved: out.filter((x) => x.queued).length, duplicates: out.filter((x) => x.duplicate && !x.queued).length, errors: out.filter((x) => x.error).length };
}

export function list(ctx, { orgId, status } = {}) {
  const orgIds = orgId ? [orgId] : orgsFor(ctx, 'view.internal');
  if (!orgIds.length) return [];
  const where = [`e.org_id IN (${orgIds.map(() => '?').join(',')})`, 'e.inbox_status IS NOT NULL']; const p = [...orgIds];
  if (status) { where.push('e.inbox_status = ?'); p.push(status); }
  return q.all(`SELECT e.id, e.org_id, o.name AS org_name, e.filename, e.mime, e.size, e.sha256, e.inbox_status, e.inbox_batch, e.inbox_note, e.inbox_result, e.inbox_done_at,
      e.uploaded_at, u.display_name AS uploaded_by_name, d.display_name AS done_by_name,
      (SELECT COUNT(*) FROM observation_evidence oe WHERE oe.evidence_id = e.id) AS obs_count
    FROM evidence_files e LEFT JOIN organizations o ON o.id = e.org_id LEFT JOIN users u ON u.id = e.uploaded_by LEFT JOIN users d ON d.id = e.inbox_done_by
    WHERE ${where.join(' AND ')} ORDER BY (e.inbox_status = 'pending') DESC, e.uploaded_at DESC LIMIT 1000`, ...p);
}

// 整理完（或判定不需整理）寫下結果；改回待整理也可以
export function setStatus(ctx, id, { status, result, kind }) {
  const ev = q.get('SELECT * FROM evidence_files WHERE id = ?', id);
  if (!ev || !ev.inbox_status) throw notFound('收件匣檔案');
  assertCan(ctx, 'obs.write', ev.org_id);
  if (!INBOX_STATUS[status]) throw bad('狀態不正確');
  if (status !== 'pending' && !String(result || '').trim()) throw bad('請寫下整理結果（匯入了什麼、為什麼不需整理）');
  const patch = { inbox_status: status, inbox_result: status === 'pending' ? null : String(result).trim(), inbox_done_by: status === 'pending' ? null : ctx.userId, inbox_done_at: status === 'pending' ? null : nowIso() };
  if (kind && ev.kind === INBOX_KIND) patch.kind = kind;
  update('evidence_files', id, patch);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'inbox.status', targetType: 'evidence', targetId: id, before: { inbox_status: ev.inbox_status }, after: patch });
  return { ok: true };
}

// 從收件匣把檔案處理掉（匯入、辨識寫入、歸到標的）後自動標「已整理」；不在收件匣或已整理過的不動
export function markProcessed(ctx, evidenceId, result) {
  const ev = q.get('SELECT id, org_id, inbox_status FROM evidence_files WHERE id = ?', evidenceId);
  if (!ev || ev.inbox_status !== 'pending') return { ok: true, changed: false };
  assertCan(ctx, 'obs.write', ev.org_id);
  const patch = { inbox_status: 'done', inbox_result: String(result || '已整理').slice(0, 500), inbox_done_by: ctx.userId, inbox_done_at: nowIso() };
  update('evidence_files', ev.id, patch);
  audit({ actor: ctx.userId, actorName: ctx.name, orgId: ev.org_id, action: 'inbox.status', targetType: 'evidence', targetId: ev.id, before: { inbox_status: 'pending' }, after: patch });
  return { ok: true, changed: true };
}
