'use strict';

// 返工：不替换 readUiState/gotoRemoteDir/gotoCategory/uploadFile，执行生产回调与导航门禁。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { makeUiPage, routeKey } = require('./support/ui-fake.cjs');

function urlFor(category, dir) {
  return 'https://pan.baidu.com/disk/main#/index?category=' + encodeURIComponent(category) +
    (dir == null ? '' : '&path=' + encodeURIComponent(dir));
}

function serviceFor(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-rework-ui-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = createPanService({
    root, actionTimeoutMs: 24, pollMs: 2, uploadTimeoutMs: 100, log: () => {}, ...opts,
  });
  return { api, root };
}

function wireRemote(api, page, remote) {
  api.apiListAll = async (_page, dir) => {
    assert.equal(dir, '/inbox');
    return { errno: 0, complete: true, dir, files: remote.map((f) => ({ ...f })), count: remote.length };
  };
  page.onUploadInput = async (file) => {
    remote.push({
      fs_id: String(901 + remote.length), name: path.basename(file),
      size: fs.statSync(file).size, isdir: false,
    });
  };
}

test('返工 R5 readUiState 从真实 mainFrame 回调识别 #/index 空目录与专用上传控件', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({ initialUrl: urlFor('all', '/inbox'), views: { 'all|/inbox': { names: [], upload: true } } });
  const state = await api.readUiState(page);
  assert.ok(state);
  assert.equal(state.sourceOk, true);
  assert.equal(state.pathnameOk, true);
  assert.equal(state.routeOk, true);
  assert.equal(state.pathOk, true);
  assert.equal(state.categoryOk, true);
  assert.equal(state.path, '/inbox');
  assert.equal(state.category, 'all');
  assert.equal(state.categoryValue, 'all');
  assert.equal(state.directoryReady, true);
  assert.equal(state.categoryReady, true);
  assert.equal(state.uploadReady, true);
  assert.equal(state.ready, true);
  assert.deepEqual(Array.from(state.names), []);
});

test('返工 R5 readUiState 对错误来源、错误 pathname、错误路由和错误分类保持未就绪', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({ views: {
    'all|/inbox': { names: [], upload: true },
    '1|/inbox': { names: [], upload: true },
  } });
  const good = urlFor('all', '/inbox');
  const cases = [
    ['wrong-source', good.replace('https://pan.baidu.com', 'https://evil.invalid')],
    ['wrong-pathname', good.replace('/disk/main', '/disk/home')],
    ['wrong-route', good.replace('#/index', '#/timeline')],
    ['wrong-category', urlFor('1', '/inbox')],
  ];
  for (const [name, url] of cases) {
    page.currentUrl = url;
    page.doc = { names: ['row.txt'], upload: true };
    const state = await api.readUiState(page);
    assert.ok(state, name);
    assert.equal(state.directoryReady, false, name + ' directoryReady');
    assert.equal(state.uploadReady, false, name + ' uploadReady');
    if (name === 'wrong-source') { assert.equal(state.sourceOk, false); assert.equal(state.pathnameOk, false); }
    if (name === 'wrong-pathname') { assert.equal(state.sourceOk, true); assert.equal(state.pathnameOk, false); }
    if (name === 'wrong-route') { assert.equal(state.sourceOk, true); assert.equal(state.pathnameOk, true); assert.equal(state.routeOk, false); }
    if (name === 'wrong-category') {
      assert.equal(state.categoryOk, true);
      assert.equal(state.category, 'video');
      assert.equal(state.categoryValue, '1');
      assert.equal(state.categoryReady, true);
    }
  }
});

test('返工 R5 真实 hash 导航可从空白页进入空目录；分类切换强制刷新且不依赖上传控件', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({ views: {
    'all|/inbox': { names: [], upload: true },
    '1|/': { names: ['video-a.mp4'], upload: false },
  } });
  const nav = await api.gotoRemoteDir(page, '/inbox');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.path, '/inbox');
  assert.equal(nav.rows, 0);
  assert.equal(page.gotoCalls.length, 1);
  assert.equal(page.reloadCalls.length, 0, '首次 about:blank 全量导航不需要额外 reload');
  const cat = await api.gotoCategory(page, 'video');
  assert.equal(cat.ok, true, JSON.stringify(cat));
  assert.match(page.gotoCalls.at(-1), /category=1(?:&|$)/);
  assert.equal(cat.state.category, 'video');
  assert.equal(cat.state.categoryValue, '1');
  assert.deepEqual(Array.from(cat.state.names), ['video-a.mp4']);
  assert.equal(cat.state.categoryReady, true);
  assert.equal(cat.state.uploadReady, false);
  assert.equal(cat.state.directoryReady, false);
  assert.ok(page.reloadCalls.length >= 1, '同文档 hash 切换后必须重新取文档');
});

test('返工 R3 下载导航与分类读取不要求上传控件；陈旧行在 expectedNames 下被拒绝', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({ initialUrl: urlFor('all', '/inbox'), views: {
    'all|/inbox': { names: ['a.txt'], upload: false },
    'all|/old': { names: ['old-stale.txt'], upload: true },
  } });
  const state = await api.readUiState(page);
  assert.equal(state.directoryReady, true);
  assert.equal(state.ready, true);
  assert.equal(state.uploadReady, false);
  const nav = await api.gotoRemoteDir(page, '/inbox', { expectedNames: ['a.txt'] });
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.ok(page.reloadCalls.length >= 1);
  assert.deepEqual(Array.from(await api.readListing(page)), ['a.txt']);

  const stalePage = makeUiPage({ initialUrl: urlFor('all', '/old'), views: {
    'all|/old': { names: ['old-stale.txt'], upload: true },
    'all|/inbox': { names: [], upload: true },
  } });
  stalePage.reloadStillStale = true;
  const bad = await api.gotoRemoteDir(stalePage, '/inbox', { expectedNames: [] });
  assert.equal(bad.ok, false, '空目录目标显示旧行时必须阻断');
  assert.ok(['nav-stale', 'nav-not-ready', 'nav-mismatch'].includes(bad.reason), bad.reason);
  stalePage.reloadStillStale = false;
  const good = await api.gotoRemoteDir(stalePage, '/inbox', { expectedNames: [] });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.path, '/inbox');
  assert.equal(good.rows, 0);
});

test('返工 R5 空目录经真实生产回调上传成功，实际目录与新增 ID 被写入结果', async (t) => {
  const { api, root } = serviceFor(t);
  const remote = [];
  const local = path.join(root, 'up.txt');
  fs.writeFileSync(local, 'upload-content', 'utf8');
  const page = makeUiPage({ views: { 'all|/inbox': { names: [], upload: true } } });
  wireRemote(api, page, remote);
  const result = await api.uploadFile({}, page, local, '/inbox', false, {});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'verified');
  assert.equal(result.actualDir, '/inbox');
  assert.equal(result.newId, '901');
  assert.equal(result.name, 'up.txt');
  assert.equal(page.uploads.length, 1);
  assert.equal(page.uploads[0].file, local);
  assert.equal(remote.length, 1);
});

test('返工 R5 重定向到错误来源或错误目录时，即使空目录控件就绪也不提交；无控件同样阻断', async (t) => {
  for (const [name, redirect, upload] of [
    ['wrong-source', (url) => url.replace('https://pan.baidu.com', 'https://evil.invalid'), true],
    ['wrong-path', () => urlFor('all', '/other'), true],
    ['no-upload-control', () => urlFor('all', '/inbox'), false],
  ]) {
    const { api, root } = serviceFor(t);
    const remote = [];
    const local = path.join(root, 'up.txt');
    fs.writeFileSync(local, 'upload-content', 'utf8');
    const page = makeUiPage({ views: { 'all|/inbox': { names: [], upload } } });
    if (name !== 'no-upload-control') page.redirect = redirect;
    wireRemote(api, page, remote);
    const result = await api.uploadFile({}, page, local, '/inbox', false, {});
    assert.equal(result.ok, false, name);
    assert.equal(result.status, 'blocked', name);
    assert.equal(page.uploads.length, 0, name + ' 不得提交文件');
    assert.equal(remote.length, 0, name + ' 不得新增远端结果');
  }
});

test('返工 R5 reload 后仍是旧目录行时 uploadFile 不提交；陈旧空视图不当作目标空目录', async (t) => {
  const { api, root } = serviceFor(t);
  const remote = [];
  const local = path.join(root, 'up.txt');
  fs.writeFileSync(local, 'upload-content', 'utf8');
  const page = makeUiPage({ initialUrl: urlFor('all', '/old'), views: {
    'all|/old': { names: ['old-stale.txt'], upload: true },
    'all|/inbox': { names: [], upload: true },
  } });
  page.reloadStillStale = true;
  wireRemote(api, page, remote);
  const result = await api.uploadFile({}, page, local, '/inbox', false, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(page.uploads.length, 0);
  assert.equal(remote.length, 0);
});

// 防止未使用变量导致后续改动把 URL 构造键写错。
test('返工测试假件的 hash 键保持真实页面形状', () => {
  assert.equal(routeKey('https://pan.baidu.com/disk/main#/index?category=all&path=%2Finbox'), 'all|/inbox');
  assert.equal(routeKey('https://pan.baidu.com/disk/main#/index?category=4'), '4|/');
});
