'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeService } = require('./support/fakes.cjs');

test('R7 无登录 Cookie 时不发文件接口并明确 logged-out', async (t) => {
  const { api } = makeService(t);
  let listCalls = 0;
  api.apiList = async () => { listCalls += 1; return { errno: 0, list: [] }; };
  const result = await api.checkSession(null, { cookies: async () => [] });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'logged-out');
  assert.equal(result.authenticated, false);
  assert.equal(listCalls, 0);
});

test('R7 Cookie 在但文件接口失败不能说成未登录或空盘', async (t) => {
  const { api } = makeService(t);
  api.apiList = async () => ({ errno: -6, list: [] });
  const ctx = { cookies: async () => [{ name: 'BDUSS', value: 'fake-session' }] };
  const result = await api.checkSession(null, ctx);
  assert.equal(result.ok, false);
  assert.notEqual(result.status, 'logged-out');
  assert.notEqual(result.status, 'authenticated-empty');
  assert.equal(result.status, 'api-unavailable');
  assert.equal(result.errno, -6);
});

test('R7 API 成功且真空盘才报告 authenticated-empty', async (t) => {
  const { api } = makeService(t);
  api.apiList = async () => ({ errno: 0, list: [], count: 0, has_more: false });
  const ctx = { cookies: async () => [{ name: 'BDUSS', value: 'fake-session' }] };
  const result = await api.checkSession(null, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'authenticated-empty');
  assert.equal(result.authenticated, true);
  assert.equal(result.empty, true);
});

test('R7 分类列 DOM 有行但根清单不完整时 listDirectory 不报成功', async (t) => {
  const { api } = makeService(t);
  api.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true });
  api.apiListAll = async () => ({ errno: 0, complete: false, reason: 'capped', files: [{ name: 'row' }], count: 1 });
  const result = await api.listDirectory(null, {}, 'all');
  assert.equal(result.ok, false);
  assert.equal(result.scanComplete, false);
  assert.equal(result.reason, 'incomplete-listing');
});

test('R7 完整扫描后的空盘 listDirectory 才返回空成功', async (t) => {
  const { api } = makeService(t);
  api.checkSession = async () => ({ ok: true, status: 'authenticated-empty', authenticated: true, empty: true });
  api.apiListAll = async () => ({ errno: 0, complete: true, reason: 'short-page', files: [], count: 0 });
  const result = await api.listDirectory(null, {}, 'all');
  assert.equal(result.ok, true);
  assert.equal(result.empty, true);
  assert.deepEqual(result.files, []);
});

test('R7 启动失败区分登录目录占用与一般浏览器启动失败', () => {
  const { classifyLaunchError } = require('../scripts/lib/pan-service.cjs');
  const a = classifyLaunchError(new Error('Failed to launch: ProcessSingleton lock unavailable'));
  assert.equal(a.status, 'profile-in-use');
  assert.match(a.reason, /profile|singleton/i);
  const b = classifyLaunchError(new Error('browser executable missing'));
  assert.equal(b.status, 'browser-launch-failed');
});
