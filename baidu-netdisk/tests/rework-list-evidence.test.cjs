'use strict';

// 第四轮返工：列表证据必须限定在主表范围内。
// 离线假件按线上真实层级渲染，但只替换浏览器边界，生产回调与 CLI 路径原样执行。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { runCli } = require('../scripts/pan.cjs');
const { makeUiPage } = require('./support/ui-fake.cjs');

function pageUrl(categoryValue, dir) {
  return 'https://pan.baidu.com/disk/main#/index?category=' + encodeURIComponent(categoryValue) +
    (dir == null ? '' : '&path=' + encodeURIComponent(dir));
}

function serviceFor(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = createPanService({
    root, actionTimeoutMs: 60, pollMs: 2, log: () => {}, ...opts,
  });
  api.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  return { api, root };
}

function cliHarness(t, page, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-evidence-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createPanService({
    root, actionTimeoutMs: opts.actionTimeoutMs || 60, pollMs: 2, log: () => {},
  });
  service.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  const context = {
    pages: () => [page],
    cookies: async () => [{ name: 'BDUSS', value: 'fake-session' }],
    close: async () => {},
  };
  const out = [];
  const err = [];
  let launched = 0;
  return {
    service, root, out, err,
    get launched() { return launched; },
    deps: {
      createService: () => service,
      launchBrowser: async () => { launched += 1; return context; },
      stdout: (line) => out.push(String(line)),
      stderr: (line) => err.push(String(line)),
    },
  };
}

function namesOf(count, prefix) {
  return Array.from({ length: count }, (_, i) => prefix + '-' + String(i + 1) + '.dat');
}

test('真实层级：常驻 .s-pan-list-loading 容器与侧栏空态下，doc/video/audio/other 仍读取全部可见行', async (t) => {
  const counts = { doc: 35, video: 34, audio: 30, other: 34 };
  const values = { doc: '4', video: '1', audio: '2', other: '6' };
  for (const [name, count] of Object.entries(counts)) {
    const { api } = serviceFor(t);
    const names = namesOf(count, name);
    const page = makeUiPage({
      initialUrl: pageUrl(values[name]),
      views: {
        [values[name] + '|/']: { names, upload: false, sidebarEmpty: true, persistentLoading: true },
      },
    });
    const state = await api.readUiState(page);
    assert.ok(state, name);
    // 常驻容器不是加载指示器；侧栏空态不是主表空态。
    assert.equal(state.loading, false, name + ' 常驻容器与侧栏不得触发 loading');
    assert.equal(state.emptyMarker, false, name + ' 侧栏空态不得成为文件列表空态');
    assert.equal(state.listReady, true, name + ' listReady');
    assert.equal(state.categoryReady, true, name + ' categoryReady');
    assert.deepEqual(state.names, names, name + ' 行数与顺序完整');
    assert.equal(state.names.length, count, name + ' 行数');
  }
});

test('bt 真实主表空态在常驻容器内可识别，侧栏空态不影响空分类就绪', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    initialUrl: pageUrl('7'),
    views: {
      '7|/': {
        names: [], upload: false, empty: true, sidebarEmpty: true, persistentLoading: true,
        categoryApi: { infoCount: 0 },
      },
    },
  });
  const state = await api.readUiState(page);
  assert.equal(state.category, 'bt');
  assert.equal(state.loading, false);
  assert.equal(state.emptyMarker, true);
  assert.equal(state.listReady, false);
  // 仅看到 DOM 空标记还不够；没有本分类接口证据不得确认空态。
  assert.equal(state.emptyReady, false);
  assert.equal(state.listSettled, false);
  assert.equal(state.categoryReady, false);
  const withEvidence = await api.readUiState(page, { observed: true, infoCount: 0, errno: 0 });
  assert.equal(withEvidence.emptyMarker, true);
  assert.equal(withEvidence.emptyReady, true);
  assert.equal(withEvidence.listSettled, true);
  assert.equal(withEvidence.categoryReady, true);
  assert.deepEqual(state.names, []);

  const listing = await api.listDirectory(page, null, 'bt');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'partial');
  assert.equal(listing.reason, 'incomplete-listing');
  assert.equal(listing.category, 'bt');
  assert.equal(listing.categoryValue, '7');
  assert.equal(listing.empty, true);
  assert.equal(listing.total, 0);
  assert.deepEqual(listing.files, []);
  assert.equal(listing.scanComplete, false);
  assert.equal(listing.source, 'dom-category');
});

test('仅侧栏空态、主表外空态或隐藏的真实空态都不能确认文件列表为空', async (t) => {
  const cases = [
    { label: '仅侧栏空态', view: { names: [], upload: false, sidebarEmpty: true, persistentLoading: true } },
    { label: '主表内隐藏空态', view: { names: [], upload: false, hiddenEmpty: true } },
    { label: '侧栏嵌套主表空态类名', view: { names: [], upload: false, sidebarEmpty: true, emptyOnlySidebar: true } },
  ];
  for (const c of cases) {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': c.view },
    });
    const state = await api.readUiState(page);
    assert.equal(state.loading, false, c.label + ' 无活动 loading');
    assert.equal(state.emptyMarker, false, c.label + ' 不得识别为主表空态');
    assert.equal(state.emptyReady, false, c.label + ' emptyReady');
    assert.equal(state.listReady, false, c.label + ' listReady');
    assert.equal(state.listSettled, false, c.label + ' listSettled');
    assert.equal(state.categoryReady, false, c.label + ' categoryReady');
    assert.deepEqual(state.names, [], c.label + ' names');
  }
});

test('隐藏行与主表外相似 file-name 元素都不算可见列表证据', async (t) => {
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': { names: [], hiddenNames: ['hidden-only.docx'], upload: false } },
    });
    const state = await api.readUiState(page);
    assert.deepEqual(state.names, []);
    assert.equal(state.listReady, false);
    assert.equal(state.emptyReady, false);
    assert.equal(state.categoryReady, false);
    const nav = await api.gotoCategory(page, 'doc');
    assert.equal(nav.ok, false);
    assert.equal(nav.reason, 'nav-not-ready');
  }
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': { names: ['visible.docx'], hiddenNames: ['hidden.docx'], upload: false } },
    });
    const state = await api.readUiState(page);
    assert.deepEqual(state.names, ['visible.docx']);
    assert.equal(state.listReady, true);
    assert.equal(state.categoryReady, true);
    const listing = await api.listDirectory(page, null, 'doc');
    assert.equal(listing.status, 'partial');
    assert.deepEqual(listing.files.map((f) => f.name), ['visible.docx']);
  }
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': { names: [], orphanNames: ['outside-table.docx'], upload: false } },
    });
    const state = await api.readUiState(page);
    assert.deepEqual(state.names, []);
    assert.equal(state.emptyMarker, false);
    assert.equal(state.listReady, false);
    assert.equal(state.categoryReady, false);
    const nav = await api.gotoCategory(page, 'doc');
    assert.equal(nav.ok, false);
    assert.equal(nav.reason, 'nav-not-ready');
  }
});

test('真正可见的 loading 遮罩、skeleton、aria-busy 即使已有行也不得就绪；隐藏 loading 不阻塞', async (t) => {
  const activeCases = [
    { label: '可见 loading 遮罩', view: { activeLoading: true } },
    { label: '可见 skeleton', view: { skeleton: true } },
    { label: 'aria-busy=true', view: { ariaBusy: true } },
  ];
  for (const c of activeCases) {
    const { api } = serviceFor(t, { actionTimeoutMs: 40 });
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': { names: ['doc.docx'], upload: false, ...c.view } },
    });
    const state = await api.readUiState(page);
    assert.equal(state.loading, true, c.label + ' loading');
    assert.equal(state.listReady, false, c.label + ' listReady');
    assert.equal(state.emptyReady, false, c.label + ' emptyReady');
    assert.equal(state.listSettled, false, c.label + ' listSettled');
    assert.equal(state.categoryReady, false, c.label + ' categoryReady');
    assert.deepEqual(state.names, ['doc.docx'], c.label + ' 行仍可被读取，但不得作为就绪');
    const nav = await api.gotoCategory(page, 'doc');
    assert.equal(nav.ok, false, c.label + ' gotoCategory');
    assert.equal(nav.reason, 'nav-not-ready', c.label);
    const listing = await api.listDirectory(page, null, 'doc');
    assert.equal(listing.ok, false, c.label + ' listDirectory');
    assert.equal(listing.status, 'nav-not-ready', c.label);
    assert.equal(listing.reason, 'nav-not-ready', c.label);
    assert.equal(listing.scanComplete, false, c.label);
    assert.deepEqual(listing.files, [], c.label);
  }
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('4'),
      views: { '4|/': { names: ['doc.docx'], upload: false, hiddenLoading: true } },
    });
    const state = await api.readUiState(page);
    assert.equal(state.loading, false);
    assert.equal(state.listReady, true);
    assert.equal(state.categoryReady, true);
    const listing = await api.listDirectory(page, null, 'doc');
    assert.equal(listing.status, 'partial');
    assert.deepEqual(listing.files.map((f) => f.name), ['doc.docx']);
  }
});

test('listDirectory 使用 gotoCategory 同一次匹配的快照 names，不二次读取混入其他分类', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    initialUrl: 'about:blank',
    views: {
      '4|/': { names: ['doc-only.docx'], upload: false },
      'all|/': { names: ['all-only.txt'], upload: true },
    },
  });
  const originalEvaluate = page.frame.evaluate.bind(page.frame);
  let switched = false;
  page.frame.evaluate = async (fn, arg) => {
    const result = await originalEvaluate(fn, arg);
    if (!switched && result && result.category === '4' && Array.isArray(result.names) && result.names.includes('doc-only.docx')) {
      switched = true;
      page.currentUrl = pageUrl('all', '/');
      page.doc = page.viewFor(page.currentUrl);
    }
    return result;
  };
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(switched, true, '应至少完成一次 doc 列表快照');
  assert.equal(listing.status, 'partial');
  assert.equal(listing.category, 'doc');
  assert.equal(listing.categoryValue, '4');
  assert.equal(listing.source, 'dom-category');
  assert.equal(listing.scanComplete, false);
  assert.deepEqual(listing.files.map((f) => f.name), ['doc-only.docx']);
  assert.equal(listing.files.some((f) => f.name === 'all-only.txt'), false, '不得混入 all 分类的行');
});

test('保留 all 空目录的目录/上传就绪规则，但活动列表 loading 仍阻断上传就绪', async (t) => {
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('all', '/'),
      views: { 'all|/': { names: [], upload: true, sidebarEmpty: true, persistentLoading: true } },
    });
    const state = await api.readUiState(page);
    assert.equal(state.loading, false);
    assert.equal(state.categoryReady, true);
    assert.equal(state.directoryReady, true);
    assert.equal(state.uploadReady, true);
  }
  {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl('all', '/'),
      views: { 'all|/': { names: [], upload: true, activeLoading: true } },
    });
    const state = await api.readUiState(page);
    assert.equal(state.loading, true);
    assert.equal(state.categoryReady, false);
    assert.equal(state.directoryReady, false);
    assert.equal(state.uploadReady, false);
  }
});

test('CLI list bt 在常驻容器+侧栏空态+真实主表空态下输出空 partial 并退出 6', async (t) => {
  const page = makeUiPage({
    views: {
      '7|/': {
        names: [], upload: false, empty: true, sidebarEmpty: true, persistentLoading: true,
        categoryApi: { infoCount: 0 },
      },
    },
  });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'bt', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  assert.equal(h.launched, 1);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.command, 'list');
  assert.equal(value.status, 'partial');
  assert.equal(value.reason, 'incomplete-listing');
  assert.equal(value.category, 'bt');
  assert.equal(value.categoryValue, '7');
  assert.equal(value.empty, true);
  assert.equal(value.total, 0);
  assert.equal(value.scanComplete, false);
  assert.equal(value.source, 'dom-category');
  assert.deepEqual(value.files, []);
});

test('CLI list doc 在真正活动加载或仅隐藏/主表外行时以 nav-not-ready 退出 6 且不返回文件', async (t) => {
  const cases = [
    { label: '可见 loading', view: { names: ['doc.docx'], upload: false, activeLoading: true } },
    { label: '隐藏行', view: { names: [], hiddenNames: ['hidden.docx'], upload: false } },
    { label: '主表外行', view: { names: [], orphanNames: ['outside.docx'], upload: false } },
    { label: '仅侧栏空态', view: { names: [], upload: false, sidebarEmpty: true } },
  ];
  for (const c of cases) {
    const page = makeUiPage({ views: { '4|/': c.view } });
    const h = cliHarness(t, page, { actionTimeoutMs: 40 });
    const r = await runCli(['list', 'doc', '--json'], h.deps);
    assert.equal(r.exitCode, 6, c.label);
    const value = JSON.parse(h.out.at(-1));
    assert.equal(value.status, 'nav-not-ready', c.label);
    assert.equal(value.reason, 'nav-not-ready', c.label);
    assert.equal(value.category, 'doc', c.label);
    assert.equal(value.categoryValue, '4', c.label);
    assert.equal(value.scanComplete, false, c.label);
    assert.deepEqual(value.files, [], c.label);
  }
});
