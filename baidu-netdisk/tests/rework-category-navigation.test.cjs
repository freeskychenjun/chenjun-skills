'use strict';

// 第三轮返工：分类页面值是数字；就绪必须等列表行或可见空态，不能仅凭 hash 读空 DOM。
// 这些测试只替换浏览器边界，执行真实的 readUiState/gotoCategory/listDirectory 回调与 CLI 路径。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { runCli } = require('../scripts/pan.cjs');
const { makeUiPage } = require('./support/ui-fake.cjs');

const PAGE_VALUES = Object.freeze({ all: 'all', video: '1', audio: '2', doc: '4', other: '6', bt: '7' });

function pageUrl(categoryValue, dir) {
  return 'https://pan.baidu.com/disk/main#/index?category=' + encodeURIComponent(categoryValue) +
    (dir == null ? '' : '&path=' + encodeURIComponent(dir));
}

function serviceFor(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-category-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = createPanService({
    root, actionTimeoutMs: 60, pollMs: 2, log: () => {}, ...opts,
  });
  api.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  return { api, root };
}

function cliHarness(t, page, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-category-cli-'));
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
  let made = 0;
  return {
    service, root, out, err,
    get launched() { return launched; },
    get made() { return made; },
    deps: {
      createService: () => { made += 1; return service; },
      launchBrowser: async () => { launched += 1; return context; },
      stdout: (line) => out.push(String(line)),
      stderr: (line) => err.push(String(line)),
    },
  };
}

test('分类值数字映射与反向解析在生产 readUiState 回调中一致', async (t) => {
  for (const [name, value] of Object.entries(PAGE_VALUES)) {
    const { api } = serviceFor(t);
    const page = makeUiPage({
      initialUrl: pageUrl(value),
      views: { [value + '|/']: { names: ['row-' + name + '.txt'], upload: false } },
    });
    const state = await api.readUiState(page);
    assert.ok(state, name);
    assert.equal(state.categoryOk, true, name + ' categoryOk');
    assert.equal(state.category, name, name + ' 反向解析为 CLI 名称');
    assert.equal(state.categoryValue, value, name + ' 保留页面值');
    assert.equal(state.path, '/', name + ' 分类页位于根目录');
    assert.equal(state.listReady, true, name + ' 列表行已出现');
    assert.equal(state.listSettled, true, name + ' listSettled');
    assert.equal(state.categoryReady, true, name + ' categoryReady');
  }
});

test('英文旧页面 hash 不再被当作有效分类', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    initialUrl: pageUrl('video'),
    views: { 'video|/': { names: ['v.mp4'], upload: false } },
  });
  const state = await api.readUiState(page);
  assert.ok(state);
  assert.equal(state.categoryOk, false);
  assert.equal(state.category, '');
  assert.equal(state.categoryValue, 'video');
  assert.equal(state.categoryReady, false);
});

test('gotoCategory 把 CLI 名称转换为页面数字，并等待延迟渲染的列表行', async (t) => {
  for (const [name, value] of Object.entries(PAGE_VALUES)) {
    const { api } = serviceFor(t, { actionTimeoutMs: 250 });
    const page = makeUiPage({
      views: {
        [value + '|/']: { names: ['delayed-' + name + '.dat'], upload: false, readyAfter: 3 },
      },
    });
    const nav = await api.gotoCategory(page, name);
    assert.equal(nav.ok, true, name + ': ' + JSON.stringify(nav));
    assert.equal(nav.state.category, name);
    assert.equal(nav.state.categoryValue, value);
    assert.equal(nav.state.path, '/');
    assert.equal(nav.state.listReady, true);
    assert.equal(nav.state.categoryReady, true);
    assert.match(page.gotoCalls.at(-1), new RegExp('category=' + value + '(?:&|$)'), name + ' 页面 URL 使用数字值');
  }
});

test('延迟渲染期间 readUiState 的 categoryReady 保持 false，行出现后才就绪', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    initialUrl: pageUrl('4'),
    views: { '4|/': { names: ['report.docx'], upload: false, readyAfter: 3 } },
  });
  const first = await api.readUiState(page);
  assert.equal(first.categoryOk, true);
  assert.equal(first.listReady, false);
  assert.equal(first.emptyReady, false);
  assert.equal(first.listSettled, false);
  assert.equal(first.categoryReady, false);
  const second = await api.readUiState(page);
  assert.equal(second.listSettled, false);
  assert.equal(second.categoryReady, false);
  const third = await api.readUiState(page);
  assert.equal(third.listReady, true);
  assert.equal(third.categoryReady, true);
  assert.deepEqual(Array.from(third.names), ['report.docx']);
});

test('已有可见列表行时，残留 loading/skeleton 标志不阻塞分类就绪', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    initialUrl: pageUrl('4'),
    // 真实页面可能始终保留一个非零尺寸的加载类元素；已渲染的行应优先证明列表已出现。
    views: { '4|/': { names: ['report.docx'], upload: false, loading: true } },
  });
  const state = await api.readUiState(page);
  assert.equal(state.categoryOk, true);
  assert.equal(state.listReady, true);
  assert.equal(state.emptyReady, false);
  assert.equal(state.listSettled, true);
  assert.equal(state.categoryReady, true);
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.deepEqual(Array.from(nav.state.names), ['report.docx']);
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'partial');
  assert.equal(listing.scanComplete, false);
  assert.deepEqual(listing.files.map((f) => f.name), ['report.docx']);
});

test('可见空态标记使空分类就绪，但 listDirectory 仍返回 partial / scanComplete:false', async (t) => {
  // 全量并发跑套件时事件循环可能被发布类长测暂时占用；给正例留出调度余量，语义断言不变。
  const { api } = serviceFor(t, { actionTimeoutMs: 500 });
  const page = makeUiPage({
    views: {
      '4|/': {
        names: [], upload: false, empty: true,
        // 空是负结论：必须有本分类 categorylist 的 errno=0 / info=[] 证据。
        categoryApi: { infoCount: 0 },
      },
    },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.state.emptyReady, true);
  assert.equal(nav.state.listSettled, true);
  assert.equal(nav.state.listReady, false);
  assert.equal(nav.state.categoryReady, true);
  assert.deepEqual(Array.from(nav.state.names), []);
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'partial');
  assert.equal(listing.reason, 'incomplete-listing');
  assert.equal(listing.scanComplete, false);
  assert.equal(listing.source, 'dom-category');
  assert.equal(listing.empty, true);
  assert.equal(listing.total, 0);
  assert.deepEqual(listing.files, []);
  assert.equal(listing.category, 'doc');
  assert.equal(listing.categoryValue, '4');
});

test('空 DOM 且无可靠空态时超时返回 nav-not-ready，不伪造空的分类结果', async (t) => {
  const { api } = serviceFor(t, { actionTimeoutMs: 30 });
  const page = makeUiPage({
    views: { '4|/': { names: [], upload: false } },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, false);
  assert.equal(nav.reason, 'nav-not-ready');
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'nav-not-ready');
  assert.equal(listing.reason, 'nav-not-ready');
  assert.equal(listing.scanComplete, false);
  assert.deepEqual(listing.files, []);
});

test('分类被重定向回 all 时拒绝为 nav-mismatch，且不泄露 all 的分类外文件', async (t) => {
  const { api } = serviceFor(t, { actionTimeoutMs: 30 });
  const page = makeUiPage({
    views: {
      '4|/': { names: ['目标文档.docx'], upload: false },
      'all|/': { names: ['all-only.txt'], upload: true },
    },
  });
  page.redirect = (url) => String(url).replace('category=4', 'category=all');
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, false, JSON.stringify(nav));
  assert.equal(nav.reason, 'nav-mismatch');
  assert.equal(nav.actualCategory, 'all');
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'nav-mismatch');
  assert.equal(listing.reason, 'nav-mismatch');
  assert.equal(listing.scanComplete, false);
  assert.deepEqual(listing.files, []);
});

test('根目录 all 仍走 API 完整清单；gotoRemoteDir 根目录与分类根路径都保持就绪', async (t) => {
  const { api } = serviceFor(t);
  let listedDir = null;
  api.apiListAll = async (_page, dir) => {
    listedDir = dir;
    return {
      errno: 0, complete: true, dir, count: 1,
      files: [{ name: 'root.txt', fs_id: '1', path: '/root.txt', isdir: false, size: 1 }],
    };
  };
  const rootPage = makeUiPage({
    initialUrl: pageUrl('all', '/'),
    views: { 'all|/': { names: ['root.txt'], upload: true } },
  });
  const rootNav = await api.gotoRemoteDir(rootPage, '/');
  assert.equal(rootNav.ok, true, JSON.stringify(rootNav));
  assert.equal(rootNav.path, '/');
  assert.deepEqual(Array.from(await api.readListing(rootPage)), ['root.txt']);
  const listing = await api.listDirectory(rootPage, null, 'all');
  assert.equal(listing.ok, true);
  assert.equal(listing.status, 'ok');
  assert.equal(listing.scanComplete, true);
  assert.equal(listing.source, 'api-pages');
  assert.equal(listedDir, '/');
  assert.equal(listing.files[0].path, '/root.txt');

  const catPage = makeUiPage({
    initialUrl: pageUrl('4'),
    views: { '4|/': { names: ['doc.pdf'], upload: false } },
  });
  const catState = await api.readUiState(catPage);
  assert.equal(catState.path, '/');
  assert.equal(catState.category, 'doc');
  assert.equal(catState.categoryReady, true);
});

test('image 与非法分类在服务入口被拒绝，不发起页面导航', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({ views: {} });
  const nav = await api.gotoCategory(page, 'image');
  assert.equal(nav.ok, false);
  assert.equal(nav.reason, 'unsupported-category');
  assert.equal(page.gotoCalls.length, 0);
  const listing = await api.listDirectory(page, null, 'image');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'unsupported-category');
  assert.equal(listing.scanComplete, false);
  assert.deepEqual(listing.files, []);
  assert.equal(page.gotoCalls.length, 0);
  const bad = await api.gotoCategory(page, 'not-a-category');
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'invalid-category');
  assert.equal(page.gotoCalls.length, 0);
});

test('CLI list image 在创建服务和启动浏览器前以 unsupported-category 退出 2', async (t) => {
  const page = makeUiPage({ views: {} });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'image', '--json'], h.deps);
  assert.equal(r.exitCode, 2);
  assert.equal(h.made, 0);
  assert.equal(h.launched, 0);
  assert.equal(page.gotoCalls.length, 0);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.reason, 'unsupported-category');
  assert.equal(value.exitCode, 2);
});

test('CLI list doc 走真实服务与生产回调：数字分类映射、partial、scanComplete:false、退出 6', async (t) => {
  const page = makeUiPage({
    views: { '4|/': { names: ['文档A.docx', '文档B.pdf'], upload: false } },
  });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'doc', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  assert.equal(h.launched, 1);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.command, 'list');
  assert.equal(value.status, 'partial');
  assert.equal(value.reason, 'incomplete-listing');
  assert.equal(value.scanComplete, false);
  assert.equal(value.source, 'dom-category');
  assert.equal(value.category, 'doc');
  assert.equal(value.categoryValue, '4');
  assert.equal(value.total, 2);
  assert.deepEqual(value.files.map((f) => f.name), ['文档A.docx', '文档B.pdf']);
  assert.ok(page.gotoCalls.some((u) => /category=4(?:&|$)/.test(u)), '页面 URL 使用 category=4');
  assert.equal(page.gotoCalls.some((u) => /category=doc(?:&|$)/.test(u)), false);
});

test('CLI list doc 在残留 loading 标志但已有列表行时仍读取分类并退出 6', async (t) => {
  const page = makeUiPage({
    views: { '4|/': { names: ['文档A.docx'], upload: false, loading: true } },
  });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'doc', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.status, 'partial');
  assert.equal(value.reason, 'incomplete-listing');
  assert.equal(value.scanComplete, false);
  assert.equal(value.category, 'doc');
  assert.equal(value.categoryValue, '4');
  assert.deepEqual(value.files.map((f) => f.name), ['文档A.docx']);
});

test('CLI list doc 遇到回落 all 或延迟超时分别以 nav-mismatch / nav-not-ready 退出 6', async (t) => {
  const mismatchPage = makeUiPage({
    views: {
      '4|/': { names: ['doc.docx'], upload: false },
      'all|/': { names: ['all-only.txt'], upload: true },
    },
  });
  mismatchPage.redirect = (url) => String(url).replace('category=4', 'category=all');
  const mismatch = cliHarness(t, mismatchPage, { actionTimeoutMs: 30 });
  const mismatchRun = await runCli(['list', 'doc', '--json'], mismatch.deps);
  assert.equal(mismatchRun.exitCode, 6);
  const mismatchValue = JSON.parse(mismatch.out.at(-1));
  assert.equal(mismatchValue.status, 'nav-mismatch');
  assert.equal(mismatchValue.reason, 'nav-mismatch');
  assert.equal(mismatchValue.scanComplete, false);
  assert.deepEqual(mismatchValue.files, []);

  const slowPage = makeUiPage({
    views: { '4|/': { names: ['doc.docx'], upload: false, readyAfter: 100000 } },
  });
  const slow = cliHarness(t, slowPage, { actionTimeoutMs: 30 });
  const slowRun = await runCli(['list', 'doc', '--json'], slow.deps);
  assert.equal(slowRun.exitCode, 6);
  const slowValue = JSON.parse(slow.out.at(-1));
  assert.equal(slowValue.status, 'nav-not-ready');
  assert.equal(slowValue.reason, 'nav-not-ready');
  assert.equal(slowValue.scanComplete, false);
  assert.deepEqual(slowValue.files, []);
});
