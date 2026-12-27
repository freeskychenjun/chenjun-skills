'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeService } = require('./support/fakes.cjs');

const HUNG = Symbol('hung-callback');
const NOW_SEC = 1700000000;
const DAY = 86400;

function response(value) {
  return { httpStatus: 200, text: JSON.stringify(value) };
}

function withDeadline(promise, ms = 300) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(HUNG), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Execute the real page.evaluate callback against a browser-shaped sandbox.
// fetch is the only external boundary replaced; no real network is available.
function pageWithFetch(fetchImpl) {
  return {
    evaluate(fn, arg) {
      const sandbox = {
        fetch: fetchImpl, AbortController, setTimeout, clearTimeout,
        encodeURIComponent, decodeURIComponent, URL, Promise, Error,
      };
      return vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(arg)})`, sandbox, { timeout: 1000 });
    },
  };
}

test('第二轮 R4 即使已有同范围预览，share-dir --yes 缺少本次 planId 也不消费旧计划、不创建', async (t) => {
  const { api } = makeService(t);
  const file = { fs_id: '1', name: 'a.txt', path: '/dir/a.txt', size: 3, isdir: false };
  api.walkRemote = async () => ({
    root: '/dir', recursive: false, files: [file], dirs: [], errors: [], complete: true,
    concurrency: 4, retries: 1,
  });
  let posts = 0;
  api.verifyTargetSnapshot = async () => ({ ok: true, names: ['a.txt'] });
  api.getToken = async () => 'fake-token';
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0, pages: 1 });
  api.postShareSet = async () => { posts += 1; return response({ errno: -1 }); };

  const preview = await api.shareDir(null, '/dir', { period: '7' });
  assert.equal(preview.status, 'need-confirm');
  assert.ok(preview.planId);
  const implicit = await api.shareDir(null, '/dir', { period: '7', yes: true });
  assert.equal(implicit.ok, false);
  assert.equal(implicit.status, 'need-confirm');
  assert.equal(implicit.reason, 'plan-required');
  assert.equal(implicit.submitted, false);
  assert.equal(implicit.planned, 1);
  assert.notEqual(implicit.planId, preview.planId);
  assert.equal(posts, 0);
  const oldPlan = api.plans.get(preview.planId);
  assert.equal(oldPlan.usedAt ?? null, null, '缺少 planId 不得回退并消费最新计划');
});

test('第二轮 R6 即使已有同范围预览，share-cancel --yes 缺少本次 planId 也不消费旧计划、不撤销', async (t) => {
  const { api } = makeService(t);
  let removed = false;
  let posts = 0;
  const record = {
    shareid: 's1', shareId: 's1', status: 0, expiredType: 0,
    lastExpireTime: NOW_SEC + 3 * DAY, typicalPath: '/file.txt',
    shortlink: 'https://pan.baidu.com/s/private', passwd: 'PW01',
  };
  api.fetchShares = async () => ({
    errno: 0, complete: true, list: removed ? [] : [{ ...record }],
    count: removed ? 0 : 1, pages: 1, serverTime: 1700000000000,
  });
  api.getToken = async () => 'fake-token';
  api.checkShareDead = async () => ({ dead: true });
  api.cancelShareIds = async (_page, ids) => {
    posts += 1;
    removed = true;
    return response({ errno: 0 });
  };

  const preview = await api.cancelShares(null, ['s1'], {});
  assert.equal(preview.status, 'need-confirm');
  assert.ok(preview.planId);
  const implicit = await api.cancelShares(null, ['s1'], { yes: true });
  assert.equal(implicit.ok, false);
  assert.equal(implicit.status, 'need-confirm');
  assert.equal(implicit.reason, 'plan-required');
  assert.equal(implicit.submitted, false);
  assert.notEqual(implicit.planId, preview.planId);
  assert.equal(posts, 0);
  const oldPlan = api.plans.get(preview.planId);
  assert.equal(oldPlan.usedAt ?? null, null, '缺少 planId 不得回退并消费最新计划');
});

test('第二轮 R7 getToken 的真实回调把中止信号传给 fetch，请求超时有界且不重试', async (t) => {
  const { api } = makeService(t, { networkTimeoutMs: 25 });
  const calls = [];
  const fetchImpl = (url, init = {}) => {
    calls.push({ url, init });
    return new Promise((_, reject) => {
      if (init.signal) {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      }
    });
  };
  const page = pageWithFetch(fetchImpl);
  const started = Date.now();
  const token = await withDeadline(api.getToken(page), 300);
  const elapsed = Date.now() - started;
  assert.equal(token, '');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal, '生产 fetch 调用应带 AbortSignal');
  assert.equal(calls[0].init.signal.aborted, true);
  assert.ok(elapsed < 250, `耗时应受 networkTimeoutMs 约束，实际 ${elapsed}ms`);
});

test('第二轮 R7 requestJson 的真实回调读取挂起 body 同样有界，超时中止且不把半包当 JSON', async (t) => {
  const { api } = makeService(t, { networkTimeoutMs: 25 });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    return {
      status: 200,
      // Intentionally ignore AbortSignal: the callback itself must still bound body reading.
      text: () => new Promise(() => {}),
    };
  };
  const page = pageWithFetch(fetchImpl);
  const started = Date.now();
  const raw = await withDeadline(api.requestJson(page, '/api/read-only'), 300);
  const elapsed = Date.now() - started;
  assert.notEqual(raw, HUNG, '挂起 body 必须由生产回调超时返回，而不是等待测试边界');
  assert.equal(raw.httpStatus, 0);
  assert.equal(raw.text, '');
  assert.equal(raw.json, null);
  assert.match(String(raw.error), /timeout/i);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].init.signal, '生产 fetch 调用应带 AbortSignal');
  assert.equal(calls[0].init.signal.aborted, true);
  assert.ok(elapsed < 250, `耗时应受 networkTimeoutMs 约束，实际 ${elapsed}ms`);
});
