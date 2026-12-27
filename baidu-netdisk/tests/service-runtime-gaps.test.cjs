'use strict';

// 生产 API 层中会改变风险决策的缺口：不能只让纯函数测试通过。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');

function makeService(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-gaps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const api = createPanService({ root, ...options });
  api.log = () => {};
  return { api, root };
}

function file(fsId, name, extra = {}) {
  return { fs_id: String(fsId), name, server_filename: name, path: '/dir/' + name, size: 5, isdir: false, ...extra };
}

test('R1 完整扫描恰好一条模糊命中时 resolve 可用，多条仍歧义', async (t) => {
  const { api } = makeService(t);
  const meta = file(11, 'alpha-report.pdf');
  api.findTargets = async () => ({ capped: false, complete: true, exact: [], matched: [meta] });
  api.verifyTargetSnapshot = async (_page, candidate) => ({ ok: true, meta: candidate });
  const one = await api.resolveTarget(null, { keyword: 'report' });
  assert.equal(one.ok, true);
  assert.equal(one.meta.fs_id, '11');
  api.findTargets = async () => ({ capped: false, complete: true, exact: [], matched: [meta, file(12, 'beta-report.pdf')] });
  const many = await api.resolveTarget(null, { keyword: 'report' });
  assert.equal(many.ok, false);
  assert.equal(many.reason, 'ambiguous');
});

test('R3 分类 DOM 只读浏览明确标为不完整，不出 ok:true', async (t) => {
  const { api } = makeService(t);
  api.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  let listingReads = 0;
  api.gotoCategory = async () => ({
    ok: true,
    state: {
      category: 'video', categoryValue: '1', categoryReady: true, listSettled: true,
      categoryOk: true, names: ['one.txt'],
    },
  });
  api.readListing = async () => { listingReads += 1; return ['one.txt']; };
  const result = await api.listDirectory(null, null, 'video');
  assert.equal(listingReads, 0, '必须复用 gotoCategory 的就绪快照，不再二次读取');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'partial');
  assert.equal(result.scanComplete, false);
  assert.equal(result.source, 'dom-category');
  assert.equal(result.total, 1);
  assert.equal(result.files[0].name, 'one.txt');
});

test('R6 shares --limit 在过滤之后生效，不虚报全量条数', async (t) => {
  const { api } = makeService(t, { now: () => 1_000_000_000_000 });
  const nowSeconds = 1_000_000_000;
  const mk = (id, days) => ({
    shareid: String(id), typicalPath: '/dir/' + id + '.txt', status: 0, expiredType: 0,
    lastExpireTime: nowSeconds + days * 86400, shortlink: 'https://pan.baidu.com/s/fake' + id,
  });
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [mk(1, 1), mk(2, 2), mk(3, 99)], serverTime: nowSeconds, pages: 1 });
  const result = await api.listShares(null, { expiring: 7, limit: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.count, 1);
  assert.equal(result.totalMatched, 2);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].shareId, '1');
  assert.equal(api.readLedger('shares.json').length, 1);
});

test('R4 share-dir 默认保持直接子项，计划绑定到期时长与递归范围', async (t) => {
  const { api } = makeService(t);
  const calls = [];
  let shareCalls = 0;
  const files = [file(1, 'a.txt')];
  api.walkRemote = async (_page, dir, recursive, opts) => { calls.push({ dir, recursive, opts }); return { complete: true, files: files.slice(), errors: [], dirs: [] }; };
  api.shareByFsid = async () => { shareCalls += 1; return { status: 'failed', created: false }; };
  api.verifyCreatedShares = async (attempts) => ({ attempts, negOk: null });
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0 });
  api.getToken = async () => 'fake';
  const preview = await api.shareDir(null, '/dir', { period: '7' });
  assert.equal(preview.status, 'need-confirm');
  assert.equal(calls[0].recursive, false);
  assert.equal(preview.recursive, false);
  const changedPeriod = await api.shareDir(null, '/dir', { period: '30', yes: true, planId: preview.planId });
  assert.equal(changedPeriod.reason, 'plan-stale');
  assert.equal(changedPeriod.status, 'need-confirm');
  assert.equal(shareCalls, 0);
  const changedRange = await api.shareDir(null, '/dir', { period: '7', recursive: true, yes: true, planId: preview.planId });
  assert.equal(changedRange.status, 'need-confirm');
  assert.equal(shareCalls, 0);
  assert.equal(calls.at(-1).recursive, true);
});

test('R5/R7 同名冲突说明同大小或不同大小，--force 仍不把旧 ID 当新增', async (t) => {
  const { api, root } = makeService(t);
  const local = path.join(root, 'same.txt');
  fs.writeFileSync(local, 'abcde');
  const old = file(10, 'same.txt', { size: 5 });
  api.apiListAll = async () => ({ errno: 0, complete: true, files: [old] });
  const same = await api.uploadFile({}, null, local, '/dir');
  assert.equal(same.ok, false);
  assert.equal(same.status, 'skipped');
  assert.equal(same.reason, 'conflict');
  assert.equal(same.conflictKind, 'same-size');
  const larger = { ...old, size: 999 };
  api.apiListAll = async () => ({ errno: 0, complete: true, files: [larger] });
  const different = await api.uploadFile({}, null, local, '/dir');
  assert.equal(different.reason, 'conflict');
  assert.equal(different.conflictKind, 'different-size');
  // --force 允许新增副本，但服务端若只返回旧项没有新增 ID，不得当成已上传。
  let navigated = 0;
  let submitted = 0;
  api.gotoRemoteDir = async () => { navigated += 1; return { ok: true, path: '/dir', ready: true, rows: 1 }; };
  api.readUiState = async () => ({ ready: true, directoryReady: true, uploadReady: true, path: '/dir', names: ['same.txt'] });
  api.findUploadInput = async () => ({ setInputFiles: async () => { submitted += 1; } });
  api.apiListAll = async () => ({ errno: 0, complete: true, files: [old] });
  const forced = await api.uploadFile({}, null, local, '/dir', true, { timeoutMs: 5 });
  assert.equal(navigated, 1);
  assert.equal(submitted, 1);
  assert.equal(forced.ok, false);
  assert.notEqual(forced.status, 'verified');
  assert.notEqual(forced.newId, String(old.fs_id));
});

test('R2/R3 search 索引分页按路径去重，AND 本地收窄并显式报告 500 截断', async (t) => {
  const { api } = makeService(t);
  api.getToken = async () => 'fake-token';
  const rows = (pageNo) => {
    if (pageNo === 1) return [
      { fs_id: 1, server_filename: 'alpha beta.pdf', path: '/a/alpha beta.pdf', size: 10, isdir: 0 },
      { fs_id: 2, server_filename: 'alpha-only.pdf', path: '/a/alpha-only.pdf', size: 10, isdir: 0 },
    ];
    return [
      { fs_id: 1, server_filename: 'alpha beta.pdf', path: '/a/alpha beta.pdf', size: 10, isdir: 0 },
      { fs_id: 3, server_filename: 'alpha beta.txt', path: '/b/alpha beta.txt', size: 10, isdir: 0 },
    ];
  };
  api.requestJson = async (_page, url) => {
    if (!url.startsWith('/api/search?')) throw new Error('unexpected boundary: ' + url);
    const parsed = new URL('https://pan.invalid' + url);
    assert.equal(parsed.searchParams.get('dir'), '/');
    assert.equal(parsed.searchParams.get('recursion'), '1');
    const pageNo = Number(parsed.searchParams.get('page'));
    return { httpStatus: 200, json: { errno: 0, list: rows(pageNo), has_more: pageNo < 2 } };
  };
  const one = await api.searchIndex(null, 'alpha', {});
  assert.equal(one.ok, true);
  assert.equal(one.complete, false);
  assert.equal(one.capped, false);
  assert.equal(one.pages, 2);
  assert.equal(one.recalled, 3);
  assert.equal(one.files.length, 3);
  const both = await api.searchIndex(null, 'alpha beta', {});
  assert.equal(both.files.length, 2);
  assert.ok(both.files.every((f) => f.name.includes('alpha') && f.name.includes('beta')));
  assert.equal(both.files.some((f) => f.name === 'alpha-only.pdf'), false);
  const text = await api.searchIndex(null, 'alpha', { ext: 'txt' });
  assert.deepEqual(text.files.map((f) => f.name), ['alpha beta.txt']);
  assert.equal(text.extensions.txt, 1);
  const cappedRows = Array.from({ length: 500 }, (_, i) => ({ fs_id: 1000 + i, server_filename: 'alpha-' + i + '.txt', path: '/bulk/alpha-' + i + '.txt', size: 1, isdir: 0 }));
  api.requestJson = async () => ({ httpStatus: 200, json: { errno: 0, list: cappedRows, has_more: true } });
  const capped = await api.searchIndex(null, 'alpha', {});
  assert.equal(capped.ok, false);
  assert.equal(capped.status, 'index-capped');
  assert.equal(capped.capped, true);
  assert.equal(capped.complete, false);
  assert.equal(capped.recalled, 500);
});
