'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function load() {
  return require('../scripts/lib/plan-store.cjs');
}

test('计划绑定范围、时效并严格一次性消费', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-plan-'));
  let clock = 100000;
  let n = 0;
  const store = load().createPlanStore(home, { now: () => clock, idFactory: () => 'plan-' + (++n) });
  const first = store.issue({ command: 'share-cancel', scope: ['101', '102'], targets: [{ shareId: '101', status: 1 }, { shareId: '102', status: 1 }] }, 5000);
  assert.equal(first.id, 'plan-1');
  assert.equal(first.createdAt, 100000);
  assert.equal(first.expiresAt, 105000);
  assert.equal(store.get(first.id).scope[0], '101');
  assert.equal(store.consume(first.id).ok, true);
  const replay = store.consume(first.id);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'used');

  clock += 10;
  const second = store.issue({ command: 'share-cancel', scope: ['201'], targets: ['201'] }, 5000);
  clock += 5001;
  const expired = store.consume(second.id);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');
});

test('同一命令同一范围出新计划会作废旧计划，latest 不返回过期项', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-plan-'));
  let clock = 500;
  let n = 0;
  const store = load().createPlanStore(home, { now: () => clock, idFactory: () => 'p' + (++n) });
  const old = store.issue({ command: 'share-dir', scope: ['/资料'], targets: ['/资料'] }, 1000);
  clock += 10;
  const fresh = store.issue({ command: 'share-dir', scope: ['/资料'], targets: ['/资料'] }, 1000);
  assert.equal(store.get(old.id).supersededAt, 510);
  assert.equal(store.latest({ command: 'share-dir', scope: ['/资料'] }).id, fresh.id);
  assert.equal(store.consume(old.id).ok, false);
  clock += 1001;
  assert.equal(store.latest({ command: 'share-dir', scope: ['/资料'] }), null);
});

test('计划仓储 JSON 不依赖登录目录且文件可按 ID 读取', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-plan-'));
  const store = load().createPlanStore(home, { idFactory: () => 'abc' });
  const p = store.issue({ command: 'upload-dir', scope: ['/空目录'], targets: ['local-hash'] });
  const file = path.join(home, 'confirmation-plans', p.id + '.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.id, 'abc');
  assert.equal(raw.usedAt, null);
  assert.equal(raw.command, 'upload-dir');
});
