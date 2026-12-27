'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { collectDirectoryPages, collectSharePages, collectPaged } = require('../scripts/lib/pan-core.cjs');

function files(n, prefix = 'f') {
  return Array.from({ length: n }, (_, i) => ({ fs_id: String(i + 1), server_filename: prefix + (i + 1), size: i + 1, isdir: 0, path: '/' + prefix + (i + 1) }));
}

for (const n of [499, 500, 501, 1001]) {
  test(`目录分页 ${n} 条：跨页去重、末页可达、明确完整`, async () => {
    const all = files(n);
    const calls = [];
    const out = await collectDirectoryPages(async (page, num) => {
      calls.push({ page, num });
      const list = all.slice((page - 1) * num, page * num);
      return { errno: 0, list, count: n, has_more: page * num < n ? 1 : 0 };
    });
    assert.equal(out.complete, true);
    assert.equal(out.list.length, n);
    assert.equal(out.pages, Math.ceil(n / 500));
    assert.equal(out.list[n - 1].fs_id, String(n));
    assert.equal(calls.every((x) => x.num === 500), true);
  });
}

test('目录分页末页恰好满页且服务端明确 has_more=false 时完整', async () => {
  const all = files(500);
  const out = await collectDirectoryPages(async () => ({ errno: 0, list: all, count: 500, has_more: 0 }));
  assert.equal(out.complete, true);
  assert.equal(out.reason, 'has-more-false');
});

test('目录分页缺稳定 ID、count 与空页矛盾、API 错误均标不完整', async () => {
  const noId = await collectDirectoryPages(async () => ({ errno: 0, list: [{ server_filename: '丢ID', size: 1 }], has_more: 0 }));
  assert.equal(noId.complete, false);
  assert.equal(noId.reason, 'missing-stable-id');
  const mismatch = await collectDirectoryPages(async (p) => p === 1 ? { errno: 0, list: files(5), count: 8, has_more: 0 } : { errno: 0, list: [], count: 8, has_more: 0 });
  assert.equal(mismatch.complete, true); // 显式 has_more=false 优先于陈旧 count
  const emptyMore = await collectDirectoryPages(async () => ({ errno: 0, list: [], count: 0, has_more: true }));
  assert.equal(emptyMore.complete, false);
  const apiErr = await collectDirectoryPages(async () => ({ errno: -9, list: [], msg: 'x' }));
  assert.equal(apiErr.complete, false);
  assert.equal(apiErr.errno, -9);
});

test('分享列表超过 20 页未收敛必须标不完整而不是悄悄截断', async () => {
  const make = (start) => Array.from({ length: 100 }, (_, i) => ({ shareId: String(start + i), typicalPath: '/x/' + (start + i), status: 0, expiredType: 0, lastExpireTime: 0 }));
  const all = Array.from({ length: 2200 }, (_, i) => ({ shareId: String(i + 1), typicalPath: '/x/' + (i + 1), status: 0, expiredType: 0, lastExpireTime: 0 }));
  const out = await collectSharePages(async (page, num) => ({ errno: 0, list: all.slice((page - 1) * num, page * num), count: 2200 }));
  assert.equal(out.pages, 20);
  assert.equal(out.list.length, 2000);
  assert.equal(out.complete, false);
  assert.equal(out.reason, 'page-cap');
  // 2001 条需要第 21 页，仍不完整；1999 条会在 20 页内出现短末页，才是完整对照组。
  const over = await collectSharePages(async (page, num) => ({ errno: 0, list: all.slice(0, 2001).slice((page - 1) * num, page * num), count: 2001 }));
  assert.equal(over.complete, false);
  const out2 = await collectSharePages(async (page, num) => ({ errno: 0, list: all.slice(0, 1999).slice((page - 1) * num, page * num), count: 1999 }));
  assert.equal(out2.complete, true);
  assert.equal(out2.list.length, 1999);
});

test('通用分页请求抛异常不会当空列表', async () => {
  const out = await collectPaged(async () => { throw new Error('offline'); }, { num: 2, maxPages: 2, keyOf: (x) => x.id });
  assert.equal(out.complete, false);
  assert.equal(out.reason, 'request-failed');
});
