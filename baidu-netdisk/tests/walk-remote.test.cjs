'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

function load() {
  return require('../scripts/lib/walk.cjs');
}

function treeList(tree, stats, delayMs = 2) {
  return async (dir) => {
    stats.calls++;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    await new Promise((r) => setTimeout(r, delayMs));
    try {
      const items = tree[dir];
      if (items instanceof Error) return { errno: -1, list: [], complete: false, reason: 'request-failed' };
      if (!items) return { errno: -9, list: [], complete: false, reason: 'api-error' };
      return { errno: 0, list: items, complete: true, reason: 'short-page' };
    } finally {
      stats.active--;
    }
  };
}

function wideTree() {
  const tree = { '/': [] };
  for (let i = 0; i < 16; i++) {
    const dir = '/d' + String(i).padStart(2, '0');
    tree['/'].push({ fs_id: 'D' + i, name: 'd' + i, path: dir, isdir: true, size: 0 });
    tree[dir] = [
      { fs_id: 'F' + i + 'a', name: 'a.txt', path: dir + '/a.txt', isdir: false, size: 1 },
      { fs_id: 'F' + i + 'b', name: 'b.txt', path: dir + '/b.txt', isdir: false, size: 2 },
    ];
  }
  tree['/'].push({ fs_id: 'ROOTF', name: 'root.txt', path: '/root.txt', isdir: false, size: 3 });
  return tree;
}

test('R2 有界任务池：队列空且在途为零才结束，8 并发不丢文件', async () => {
  const { walkRemote } = load();
  const tree = wideTree();
  const stats = { calls: 0, active: 0, maxActive: 0 };
  const out = await walkRemote(null, '/', true, { list: treeList(tree, stats), concurrency: 8, retries: 0 });
  assert.equal(out.complete, true);
  assert.equal(out.files.length, 33);
  assert.equal(out.dirs.length, 16);
  assert.equal(new Set(out.files.map((x) => x.fs_id)).size, 33);
  assert.equal(out.maxActive, 8);
  assert.equal(out.concurrency, 8);
  assert.ok(Object.prototype.hasOwnProperty.call(out, 'peakQueue'));
});

test('R2 并发 1/2/4/8 与串行得到相同 ID 集合且并发峰值不越界', async () => {
  const { walkRemote } = load();
  const tree = wideTree();
  let baseline = null;
  for (const c of [1, 2, 4, 8]) {
    const stats = { calls: 0, active: 0, maxActive: 0 };
    const out = await walkRemote(null, '/', true, { list: treeList(tree, stats), concurrency: c, retries: 0 });
    const ids = out.files.map((x) => x.fs_id).sort();
    if (!baseline) baseline = ids;
    assert.deepEqual(ids, baseline, 'concurrency=' + c);
    assert.equal(out.complete, true);
    assert.ok(stats.maxActive <= c, 'peak ' + stats.maxActive + ' > ' + c);
    if (c > 1) assert.ok(stats.maxActive > 1, '并发实际生效');
  }
});

test('深链逐层遍历不重复、不漏项', async () => {
  const { walkRemote } = load();
  const tree = { '/': [] };
  let dir = '/';
  for (let i = 0; i < 35; i++) {
    const next = dir === '/' ? '/0' : dir + '/' + i;
    tree[dir].push({ fs_id: 'D' + i, name: next.split('/').pop(), path: next, isdir: true, size: 0 });
    tree[dir].push({ fs_id: 'F' + i, name: 'f' + i + '.txt', path: (dir === '/' ? '' : dir) + '/f' + i + '.txt', isdir: false, size: i });
    tree[next] = [];
    dir = next;
  }
  tree[dir].push({ fs_id: 'LASTDIR', name: 'last', path: dir + '/last', isdir: true, size: 0 });
  tree[dir + '/last'] = [];
  tree[dir].push({ fs_id: 'LAST', name: 'last.txt', path: dir + '/last.txt', isdir: false, size: 1 });
  const stats = { calls: 0, active: 0, maxActive: 0 };
  const out = await walkRemote(null, '/', true, { list: treeList(tree, stats, 0), concurrency: 4, retries: 0 });
  assert.equal(out.complete, true);
  assert.equal(out.files.length, 36);
  assert.equal(out.files.filter((x) => x.fs_id === 'LAST').length, 1);
  assert.equal(out.dirs.length, 36);
});

test('故障树：异常/不完整列举记缺口，其他分支仍完成但不伪报 complete', async () => {
  const { walkRemote } = load();
  const tree = wideTree();
  tree['/d03'] = new Error('network down');
  tree['/d05'].push({ fs_id: 'D5x', name: 'x', path: '/d05/x', isdir: true, size: 0 });
  tree['/d05/x'] = [];
  const orig = treeList(tree, { calls: 0, active: 0, maxActive: 0 }, 0);
  const stats = { calls: 0, active: 0, maxActive: 0 };
  const list = async (dir) => {
    if (dir === '/d06') return { errno: 0, list: [...tree['/d06'], ...tree['/d06']], complete: false, reason: 'duplicate-page' };
    return orig(dir);
  };
  const out = await walkRemote(null, '/', true, { list, concurrency: 4, retries: 0 });
  assert.equal(out.complete, false);
  assert.ok(out.errors.length >= 2);
  assert.ok(out.errors.some((e) => e.dir === '/d03'));
  assert.ok(out.errors.some((e) => e.dir === '/d06' && e.reason === 'duplicate-page'));
  assert.ok(out.files.some((f) => f.fs_id === 'F0a'));
  assert.ok(out.files.some((f) => f.fs_id === 'F15b'));
  assert.ok(!out.errors.some((e) => e.dir === '/d07'));
});

test('只读暂时失败有限退避后恢复；持续失败有界停止并保留缺口', async () => {
  const { walkRemote } = load();
  const tree = wideTree();
  let rootAttempts = 0;
  const stats = { calls: 0, active: 0, maxActive: 0 };
  const normal = treeList(tree, stats, 0);
  const list = async (dir) => {
    if (dir === '/' && rootAttempts++ === 0) return { errno: -1, list: [], complete: false, reason: 'request-failed' };
    return normal(dir);
  };
  let delays = 0;
  const out = await walkRemote(null, '/', true, {
    list, concurrency: 4, retries: 1, retryDelayMs: 5,
    sleep: async () => { delays++; },
  });
  assert.equal(out.complete, true);
  assert.equal(out.files.length, 33);
  assert.equal(delays, 1);
  const badStats = { calls: 0, active: 0, maxActive: 0 };
  const down = await walkRemote(null, '/', false, {
    list: async (dir) => { badStats.calls++; return { errno: -1, list: [], complete: false, reason: 'request-failed' }; },
    concurrency: 2, retries: 2, sleep: async () => {},
  });
  assert.equal(down.complete, false);
  assert.equal(badStats.calls, 3); // 初次 + 最多 retries=2 次有界重试
  assert.equal(down.errors.length, 1);
});

test('并发参数只接受 1/2/4/8；非递归只扫本级', async () => {
  const { walkRemote, parseConcurrency } = load();
  assert.equal(parseConcurrency(undefined), 8);
  assert.equal(parseConcurrency('4'), 4);
  assert.throws(() => parseConcurrency('16'));
  const tree = wideTree();
  const out = await walkRemote(null, '/', false, { list: treeList(tree, { calls: 0, active: 0, maxActive: 0 }, 0), concurrency: 2, retries: 0 });
  assert.equal(out.files.length, 1);
  assert.equal(out.dirs.length, 16);
  assert.equal(out.complete, true);
});
