// 資料收件匣：一次收多個檔案、不解析；重複檔不再存一份；整理完要寫結果
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'ems-inbox-'));
process.env.PLATFORM_DB = join(tmp, 'platform.sqlite');
process.env.AUDIT_DATA_DIR = join(tmp, 'data');
process.env.AUDIT_UPLOADS_DIR = join(tmp, 'uploads');
process.env.REPO_DIR = join(tmp, 'repo');
process.env.ACCOUNTS_FILE = join(tmp, 'accounts.json');
process.env.PLATFORM_SCHEDULER = '0';
process.env.JWT_SECRET = 'test-secret-0123456789';
mkdirSync(join(tmp, 'repo', 'src', 'content', 'hospitals'), { recursive: true });
writeFileSync(join(tmp, 'repo', 'src', 'content', 'hospitals', 'yuli.json'), JSON.stringify({ name: '臺北榮民總醫院玉里分院' }));

const db = await import('../src/platform/db.js');
const { runSeeds } = await import('../src/platform/seed.js');
const users = await import('../src/platform/users.js');
const authz = await import('../src/platform/authz.js');
const INB = await import('../src/platform/inbox.js');
db.openDb(); runSeeds();
const q = db.q;
const org = authz.orgByHid('yuli').id;
const a1 = users.bootstrapSysadmin({ username: 'admin1', displayName: '管理員甲', password: 'Admin12345x' });
const ctxOf = (id) => { q.run('UPDATE users SET must_change = 0 WHERE id = ?', id); return authz.contextFor({ uid: id }); };
const sa = ctxOf(a1);
const mk = (u, roles) => ctxOf(users.createUser(sa, { username: u, displayName: u, password: 'Passw0rd123', grants: roles.map((role) => ({ role, scopeType: 'org', scopeId: org })) }).id);
const col = mk('col', ['collector']); const viewer = mk('viewer', ['staff']);
const pdf = (s) => Buffer.from(`%PDF-1.4 ${s}`);

test('一次收多個檔案，壞檔單獨失敗不影響其他', async () => {
  const r = await INB.receive(col, { orgId: org, note: '2025 電費單', files: [{ filename: '一月.pdf', data: pdf('jan') }, { filename: '二月.pdf', data: pdf('feb') },
    { filename: 'x.exe', data: Buffer.from('MZ') }, { filename: '舊表.xls', data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]) }] });
  assert.equal(r.saved, 3); assert.equal(r.errors, 1);
  const rows = INB.list(col, { orgId: org, status: 'pending' });
  assert.equal(rows.length, 3);
  assert.ok(rows.every((x) => x.inbox_note === '2025 電費單' && x.inbox_batch === r.batch));
});

test('重複檔不再存一份；已整理的不會被丟回待整理', async () => {
  const r = await INB.receive(col, { orgId: org, files: [{ filename: '一月-再傳.pdf', data: pdf('jan') }] });
  assert.equal(r.duplicates, 1); assert.equal(r.saved, 0); assert.equal(r.files[0].queued, false);
  const jan = INB.list(col, { orgId: org }).find((x) => x.filename === '一月.pdf');
  assert.throws(() => INB.setStatus(col, jan.id, { status: 'done' }), /整理結果/);
  INB.setStatus(col, jan.id, { status: 'done', result: '匯入電號 A 一月用電 12 筆', kind: '電費單' });
  const again = await INB.receive(col, { orgId: org, files: [{ filename: '一月-第三次.pdf', data: pdf('jan') }] });
  assert.equal(again.files[0].status, 'done');
  const row = q.get('SELECT kind, inbox_status, inbox_result FROM evidence_files WHERE id = ?', jan.id);
  assert.deepEqual({ ...row }, { kind: '電費單', inbox_status: 'done', inbox_result: '匯入電號 A 一月用電 12 筆' });
  assert.equal(INB.list(col, { orgId: org, status: 'pending' }).length, 2);
});

test('系統裡已有但沒進過收件匣的檔案（例如匯入時存的佐證）直接放進收件匣', async () => {
  const E = await import('../src/platform/evidence.js');
  const ev = await E.storeEvidence(col, { orgId: org, filename: '工作簿.xlsx', data: Buffer.from([0x50, 0x4b, 0x03, 0x04, 9]), kind: '溫室氣體盤查表單' });
  const r = await INB.receive(col, { orgId: org, files: [{ filename: '工作簿-再傳.xlsx', data: Buffer.from([0x50, 0x4b, 0x03, 0x04, 9]) }] });
  assert.equal(r.saved, 1); assert.equal(r.files[0].id, ev.id); assert.equal(r.files[0].queued, true);
  assert.equal(q.get('SELECT inbox_status FROM evidence_files WHERE id = ?', ev.id).inbox_status, 'pending');
});

test('沒有填報權限不能上傳', async () => {
  await assert.rejects(() => INB.receive(viewer, { orgId: org, files: [{ filename: 'a.pdf', data: pdf('v') }] }), /權限|forbidden/i);
});
