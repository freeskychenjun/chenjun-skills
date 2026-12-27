'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pickTarget, validateTargetSnapshot, collectDirectoryPages } = require('../scripts/lib/pan-core.cjs');

function meta(fs_id, path) {
  return { fs_id: String(fs_id), path, name: path.split('/').pop(), size: 3, isdir: false };
}

test('R1 同名精确命中多条时拒绝自动选择并保留全部候选', () => {
  const a = meta(11, '/甲/报告.pdf');
  const b = meta(22, '/乙/报告.pdf');
  const picked = pickTarget({ exact: [a, b], matched: [a, b], capped: false }, '报告.pdf');
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, 'ambiguous');
  assert.deepEqual(picked.candidates.map((x) => x.fs_id), ['11', '22']);
});

test('R1 精确命中唯一但搜索索引已截断时仍拒绝写入', () => {
  const picked = pickTarget({ exact: [meta(11, '/甲/报告.pdf')], matched: [], capped: true }, '报告.pdf');
  assert.equal(picked.ok, false);
  assert.equal(picked.reason, 'incomplete-index');
});

test('R1 摘要命中多条不做模糊猜测；唯一摘要命中才允许', () => {
  const multiple = pickTarget({ exact: [], matched: [meta(1, '/a/x1.txt'), meta(2, '/b/x2.txt')], capped: false }, 'x');
  assert.equal(multiple.ok, false);
  assert.equal(multiple.reason, 'ambiguous');
  const one = pickTarget({ exact: [], matched: [meta(1, '/a/唯一.txt')], capped: false }, '唯一');
  assert.equal(one.ok, true);
  assert.equal(one.meta.fs_id, '1');
});

test('R1 执行前同一 ID 的路径、名称或大小变化均停止', () => {
  const want = { fs_id: '11', path: '/甲/报告.pdf', name: '报告.pdf', size: 3, isdir: false };
  assert.equal(validateTargetSnapshot(want, [{ ...want }]).ok, true);
  assert.equal(validateTargetSnapshot(want, [{ ...want, path: '/甲/报告（新版）.pdf', name: '报告（新版）.pdf' }]).reason, 'target-changed');
  assert.equal(validateTargetSnapshot(want, [{ ...want, size: 4 }]).reason, 'target-changed');
  assert.equal(validateTargetSnapshot(want, []).reason, 'target-missing');
  assert.equal(validateTargetSnapshot(want, [{ ...want, path: '/甲/报告.pdf' }, { ...want, path: '/乙/报告.pdf' }]).reason, 'target-duplicate-id');
});

test('R1 服务端假分页满页重复不会被当成完整列表', async () => {
  const full = Array.from({ length: 500 }, (_, i) => ({ fs_id: String(i + 1), server_filename: 'f' + i, size: 1, isdir: 0 }));
  const pages = [full, full, full];
  const out = await collectDirectoryPages(async (page) => ({ errno: 0, list: pages[page - 1] || [], has_more: 1 }), { maxPages: 3 });
  assert.equal(out.complete, false);
  assert.equal(out.reason, 'duplicate-page');
  assert.equal(out.list.length, 500);
});
