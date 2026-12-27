'use strict';

// 第五轮返工：分类页真实时间线是“初始空态 → 骨架屏 → 最终行/空态”。
// 初始空态不是空目录证据；空态必须等待本分类 /api/categorylist 的 errno=0 响应并连续稳定。
// 测试只替换浏览器边界，readUiState/gotoCategory/listDirectory 与 CLI 均为生产路径。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { runCli } = require('../scripts/pan.cjs');
const { makeUiPage } = require('./support/ui-fake.cjs');

const STAGE_BASE = Object.freeze({ upload: false, sidebarEmpty: true, persistentLoading: true });

function pageUrl(categoryValue) {
  return 'https://pan.baidu.com/disk/main#/index?category=' + encodeURIComponent(categoryValue);
}

function serviceFor(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-timeline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = createPanService({
    root, actionTimeoutMs: opts.actionTimeoutMs || 1000, pollMs: 2, log: () => {}, ...opts,
  });
  api.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  return { api, root };
}

function cliHarness(t, page, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-timeline-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createPanService({
    root, actionTimeoutMs: opts.actionTimeoutMs || 1000, pollMs: 2, log: () => {},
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

function viewFor(stages, extra = {}) {
  return {
    ...STAGE_BASE,
    timeline: stages.map((stage) => ({ ...STAGE_BASE, ...stage })),
    ...extra,
  };
}

test('生产回调：初始空态→骨架屏→行，不把导航后的初始空态当就绪', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    views: {
      '4|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: ['报告A.docx', '报告B.pdf'], empty: false },
      ], { categoryApi: { infoCount: 2 } }),
    },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.state.category, 'doc');
  assert.equal(nav.state.categoryValue, '4');
  assert.equal(nav.state.listReady, true);
  assert.equal(nav.state.categoryReady, true);
  assert.deepEqual(Array.from(nav.state.names), ['报告A.docx', '报告B.pdf']);
  assert.ok(page.evaluateCalls >= 3, '必须跨过初始空态与骨架屏，实际读取 ' + page.evaluateCalls + ' 次');
});

test('生产回调：初始空态→骨架屏→最终空态，API 空证据到达后才接受稳定空态', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    views: {
      '7|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: [], empty: true },
      ], { categoryApi: { infoCount: 0, afterPolls: 2 } }),
    },
  });
  const nav = await api.gotoCategory(page, 'bt');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.state.category, 'bt');
  assert.equal(nav.state.emptyReady, true);
  assert.equal(nav.state.categoryReady, true);
  assert.deepEqual(Array.from(nav.state.names), []);
  assert.ok(page.evaluateCalls >= 5, 'API 到达后还要连续稳定多次，实际读取 ' + page.evaluateCalls + ' 次');
});

test('生产回调：初始空态→行，有行正证据只等行', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    views: {
      '4|/': viewFor([
        { names: [], empty: true },
        { names: ['报告A.docx'], empty: false },
      ], { categoryApi: { infoCount: 1 } }),
    },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.state.listReady, true);
  assert.deepEqual(Array.from(nav.state.names), ['报告A.docx']);
  assert.ok(page.evaluateCalls >= 2, '第一帧空态不得返回，实际读取 ' + page.evaluateCalls + ' 次');
});

test('生产回调：API info 非空而 DOM 最终空态，不以空清单输出', async (t) => {
  const { api } = serviceFor(t, { actionTimeoutMs: 60 });
  const page = makeUiPage({
    views: {
      '4|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: [], empty: true },
      ], { categoryApi: { infoCount: 5 } }),
    },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, false, JSON.stringify(nav));
  assert.equal(nav.reason, 'nav-inconsistent');
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'nav-inconsistent');
  assert.equal(listing.reason, 'nav-inconsistent');
  assert.equal(listing.scanComplete, false);
  assert.equal(listing.empty, undefined);
  assert.deepEqual(listing.files, []);
});

test('生产回调：API info 为空而 DOM 有行，判不一致且不返回文件', async (t) => {
  const { api } = serviceFor(t, { actionTimeoutMs: 60 });
  const page = makeUiPage({
    views: {
      '4|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: ['报告A.docx'], empty: false },
      ], { categoryApi: { infoCount: 0 } }),
    },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, false, JSON.stringify(nav));
  assert.equal(nav.reason, 'nav-inconsistent');
  const listing = await api.listDirectory(page, null, 'doc');
  assert.equal(listing.ok, false);
  assert.equal(listing.status, 'nav-inconsistent');
  assert.equal(listing.reason, 'nav-inconsistent');
  assert.equal(listing.scanComplete, false);
  assert.equal(listing.empty, undefined);
  assert.deepEqual(listing.files, []);
});

test('生产回调：无本分类有效 API 证据的可见空态超时仍 nav-not-ready，错误分类/errno/HTTP 响应不算证据', async (t) => {
  const cases = [
    { label: '无响应', categoryApi: null },
    { label: '其他分类响应', categoryApi: { category: '1', infoCount: 0 } },
    { label: 'errno 非 0', categoryApi: { errno: 1, infoCount: 0 } },
    { label: 'HTTP 500', categoryApi: { httpStatus: 500, infoCount: 0 } },
  ];
  for (const c of cases) {
    const { api } = serviceFor(t, { actionTimeoutMs: 40 });
    const page = makeUiPage({
      views: {
        '4|/': viewFor([
          { names: [], empty: true },
          { names: [], skeleton: true },
          { names: [], empty: true },
        ], c.categoryApi == null ? {} : { categoryApi: c.categoryApi }),
      },
    });
    const nav = await api.gotoCategory(page, 'doc');
    assert.equal(nav.ok, false, c.label + ': ' + JSON.stringify(nav));
    assert.equal(nav.reason, 'nav-not-ready', c.label);
    const listing = await api.listDirectory(page, null, 'doc');
    assert.equal(listing.status, 'nav-not-ready', c.label);
    assert.deepEqual(listing.files, [], c.label);
  }
});

test('生产回调：有行但无 API 响应可立即接受，不把行路径绑死在接口', async (t) => {
  const { api } = serviceFor(t);
  const page = makeUiPage({
    views: { '4|/': { names: ['直接可读.docx'], upload: false, empty: false } },
  });
  const nav = await api.gotoCategory(page, 'doc');
  assert.equal(nav.ok, true, JSON.stringify(nav));
  assert.equal(nav.state.listReady, true);
  assert.deepEqual(Array.from(nav.state.names), ['直接可读.docx']);
});

test('CLI：初始空态→骨架屏→行仍输出 partial 行并退出 6', async (t) => {
  const page = makeUiPage({
    views: {
      '4|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: ['报告A.docx', '报告B.pdf'], empty: false },
      ], { categoryApi: { infoCount: 2 } }),
    },
  });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'doc', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.status, 'partial');
  assert.equal(value.reason, 'incomplete-listing');
  assert.equal(value.source, 'dom-category');
  assert.equal(value.scanComplete, false);
  assert.equal(value.category, 'doc');
  assert.equal(value.categoryValue, '4');
  assert.equal(value.total, 2);
  assert.deepEqual(value.files.map((f) => f.name), ['报告A.docx', '报告B.pdf']);
  assert.ok(page.evaluateCalls >= 3, 'CLI 也必须跨过初始空态与骨架屏');
});

test('CLI：初始空态→骨架屏→API 确认空态，等待稳定后输出空 partial 退出 6', async (t) => {
  const page = makeUiPage({
    views: {
      '7|/': viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: [], empty: true },
      ], { categoryApi: { infoCount: 0, afterPolls: 2 } }),
    },
  });
  const h = cliHarness(t, page);
  const r = await runCli(['list', 'bt', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.status, 'partial');
  assert.equal(value.reason, 'incomplete-listing');
  assert.equal(value.source, 'dom-category');
  assert.equal(value.scanComplete, false);
  assert.equal(value.category, 'bt');
  assert.equal(value.categoryValue, '7');
  assert.equal(value.empty, true);
  assert.equal(value.total, 0);
  assert.deepEqual(value.files, []);
  assert.ok(page.evaluateCalls >= 5, 'CLI 空态必须在 API 到达后连续稳定，实际读取 ' + page.evaluateCalls + ' 次');
});

test('CLI：API 非空+DOM 空 与 API 空+DOM 有行 都以不一致退出 6，files 为空且绝不 empty=true', async (t) => {
  const cases = [
    {
      label: 'API 非空而 DOM 空',
      view: viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: [], empty: true },
      ], { categoryApi: { infoCount: 5 } }),
    },
    {
      label: 'API 空而 DOM 有行',
      view: viewFor([
        { names: [], empty: true },
        { names: [], skeleton: true },
        { names: ['报告A.docx'], empty: false },
      ], { categoryApi: { infoCount: 0 } }),
    },
  ];
  for (const c of cases) {
    const page = makeUiPage({ views: { '4|/': c.view } });
    const h = cliHarness(t, page, { actionTimeoutMs: 60 });
    const r = await runCli(['list', 'doc', '--json'], h.deps);
    assert.equal(r.exitCode, 6, c.label);
    const value = JSON.parse(h.out.at(-1));
    assert.equal(value.status, 'nav-inconsistent', c.label);
    assert.equal(value.reason, 'nav-inconsistent', c.label);
    assert.equal(value.scanComplete, false, c.label);
    assert.equal(value.empty, undefined, c.label + ' 不得报 empty=true');
    assert.deepEqual(value.files, [], c.label);
  }
});
