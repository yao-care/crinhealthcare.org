// 設備清冊分年度：新年度清冊不蓋掉舊年度，舊年度重新匯入也不會蓋掉新年度
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'ems-roster-'));
process.env.PLATFORM_DB = join(tmp, 'platform.sqlite');
process.env.AUDIT_DATA_DIR = join(tmp, 'data');
process.env.AUDIT_UPLOADS_DIR = join(tmp, 'uploads');
process.env.REPO_DIR = join(tmp, 'repo');
process.env.PLATFORM_SCHEDULER = '0';
const { putRoster, rosterFor } = await import('../src/platform/collect-workbook.js');

test('新年度清冊放最前面，舊年度留在歷史', () => {
  let a = { devices: { year: 2025, rows: ['舊'] } };
  a = { ...a, ...putRoster(a, { year: 2026, rows: ['新'] }) };
  assert.equal(a.devices.year, 2026);
  assert.deepEqual(a.devicesHistory.map((d) => d.year), [2025]);
});

test('舊年度重新匯入只換掉那一年', () => {
  let a = { devices: { year: 2026, rows: ['新'] }, devicesHistory: [{ year: 2025, rows: ['舊'] }] };
  a = { ...a, ...putRoster(a, { year: 2025, rows: ['重匯'] }) };
  assert.equal(a.devices.year, 2026);
  assert.deepEqual(rosterFor(a, 2025).rows, ['重匯']);
  assert.equal(a.devicesHistory.length, 1);
});

test('查無該年度時用最新清冊', () => {
  assert.equal(rosterFor({ devices: { year: 2026, rows: [] } }, 2024).year, 2026);
  assert.equal(rosterFor({}, 2025), null);
});
