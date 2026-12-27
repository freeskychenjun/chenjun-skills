'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeService, tempRoot, writeText } = require('./support/fakes.cjs');

test('R7 已登录但空盘证明不完整时不报 authenticated-empty', async (t) => {
  const { api } = makeService(t);
  api.apiList = async () => ({ errno: 0, list: [] });
  const result = await api.checkSession(null, { cookies: async () => [{ name: 'BDUSS', value: 'fake-session' }] });
  assert.equal(result.ok, false);
  assert.equal(result.authenticated, true);
  assert.notEqual(result.status, 'authenticated-empty');
});

test('R1 搜索结果满页后重复页不能被当作完整召回', async (t) => {
  const { api } = makeService(t);
  api.getToken = async () => 'fake-token';
  api.requestJson = async (_page, url) => {
    const pageNo = new URL(url, 'https://pan.baidu.com').searchParams.get('page');
    const item = { fs_id: 1, server_filename: 'only.txt', path: '/only.txt', size: 1, isdir: 0 };
    return { httpStatus: 200, json: { errno: 0, list: [item], has_more: true, page: pageNo } };
  };
  const found = await api.apiSearch(null, 'only');
  assert.equal(found.errno, 0);
  assert.equal(found.capped, true, '服务端仍称还有下一页，重复页表示未穷尽');
  const indexed = await api.searchIndex(null, 'only');
  assert.equal(indexed.ok, false);
  assert.equal(indexed.status, 'index-capped');
});

test('R5 子目录未验证不会重复计入失败文件数', async (t) => {
  const { api } = makeService(t);
  const root = tempRoot(t);
  writeText(path.join(root, 'sub', 'b.txt'), 'bbb');
  writeText(path.join(root, 'sub', 'c.txt'), 'ccc');
  let uploads = 0;
  api.apiListAll = async () => ({ errno: 0, complete: true, files: [], count: 0 });
  api.ensureRemoteDir = async (_page, dir) => {
    if (dir === '/target') return { ok: true, path: dir, created: false };
    return { ok: false, reason: 'creation-unverified', path: dir };
  };
  api.uploadFile = async () => { uploads += 1; return { ok: true, status: 'verified' }; };
  const result = await api.uploadDir(null, null, root, '/target', false, {});
  assert.equal(result.ok, false);
  assert.equal(result.total, 2);
  assert.equal(result.failed, 2, '两个计划文件失败，不能加上目录失败数变成 3');
  assert.equal(uploads, 0);
});

test('R3 下载事件超时后移除页面监听器', async (t) => {
  const { api } = makeService(t);
  const listeners = new Map();
  const page = {
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
    removeListener(name, fn) { if (listeners.has(name)) listeners.get(name).delete(fn); },
    locator(selector) {
      if (selector.includes('file-name')) {
        return { evaluateAll: async () => 0, nth: () => ({ click: async () => {} }) };
      }
      return { count: async () => 1, filter() { return this; }, first() { return { click: async () => {} }; } };
    },
  };
  api.readUiState = async () => ({ ready: true, directoryReady: true, path: '/docs', names: ['a.txt'] });
  const result = await api.performDownloadToFile(null, page, { name: 'a.txt', path: '/docs/a.txt' }, path.join(tempRoot(t), 'a.part'));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'download-event-timeout');
  assert.equal((listeners.get('download') || new Set()).size, 0);
});

test('R4 已确认的批量分享在写入前再次核对每个目标，变化则只重出计划', async (t) => {
  const { api, root } = makeService(t);
  const files = [
    { fs_id: '1', name: 'a.txt', path: '/dir/a.txt', size: 3, isdir: false },
    { fs_id: '2', name: 'b.txt', path: '/dir/b.txt', size: 3, isdir: false },
  ];
  api.walkRemote = async () => ({ root: '/dir', recursive: false, files: files.slice(), dirs: [], errors: [], complete: true });
  let posts = 0;
  api.postShareSet = async () => { posts += 1; return { httpStatus: 200, text: '{"errno":-1}' }; };
  api.getToken = async () => 'fake-token';
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0 });
  let verifyCalls = 0;
  api.verifyTargetSnapshot = async (_page, meta) => {
    verifyCalls += 1;
    return meta.fsid === '1' || meta.fs_id === '1' ? { ok: true, meta } : { ok: false, reason: 'target-changed' };
  };
  const preview = await api.shareDir(null, '/dir', { period: '7' });
  assert.equal(preview.status, 'need-confirm');
  const stale = await api.shareDir(null, '/dir', { period: '7', yes: true, planId: preview.planId });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 'need-confirm');
  assert.equal(stale.submitted, false);
  assert.equal(stale.reason, 'target-changed');
  assert.notEqual(stale.planId, preview.planId);
  assert.equal(posts, 0);
  assert.equal(verifyCalls, 2);
  assert.equal(fs.existsSync(path.join(root, 'share-ledger.json')), false);
});
