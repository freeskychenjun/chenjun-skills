'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeService, readJson } = require('./support/fakes.cjs');

function response(value) {
  return { httpStatus: 200, text: JSON.stringify(value) };
}

function oneFile(name = 'a.txt') {
  return { fs_id: '1', name, path: '/dir/' + name, size: 3, isdir: false };
}

function fakeVerifier(api) {
  const state = { launches: 0, closed: 0, probes: [], records: new Map(), verifiedKind: null };
  api.launchAnonymousBrowser = async () => {
    state.launches += 1;
    return { fake: true, close: async () => { state.closed += 1; } };
  };
  api.probeShareInAnon = async (_browser, link, code, opts = {}) => {
    state.probes.push({ link, code, wantName: opts.wantName });
    if (state.verifiedKind) return { kind: state.verifiedKind };
    const rec = state.records.get(link);
    if (!rec) return { kind: 'dead' };
    return code === rec.pwd ? { kind: 'verified' } : { kind: 'rejected' };
  };
  return state;
}

test('R4 创建响应截断只 POST 一次，查询已有记录仅报告 possibleShareId 不盲目重投', async (t) => {
  const { api, root } = makeService(t);
  api.resolveTarget = async () => ({ ok: true, meta: { fs_id: '55', name: 'a.pdf', path: '/a.pdf', size: 4, isdir: false } });
  let posted = false;
  let posts = 0;
  let fetches = 0;
  api.fetchShares = async () => {
    fetches += 1;
    const list = posted ? [{ shareid: 'S9', shareId: 'S9', typicalPath: '/a.pdf', status: 0, expiredType: 0, lastExpireTime: 0, shortlink: 'https://pan.baidu.com/s/possible', passwd: '0000' }] : [];
    return { errno: 0, complete: true, list, count: list.length, pages: 1, serverTime: null };
  };
  api.getToken = async () => 'fake-token';
  api.postShareSet = async () => {
    posts += 1;
    posted = true;
    return { httpStatus: 200, text: '{"errno":0,"link":"https://pan.baidu.com/s/incomplete' };
  };
  const v = fakeVerifier(api);
  const result = await api.shareFile(null, { remotePath: '/a.pdf' }, '7', null);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'unknown');
  assert.equal(result.possibleShareId, 'S9');
  assert.equal(posts, 1);
  assert.ok(fetches >= 2);
  assert.equal(v.launches, 0);
  assert.equal(fs.existsSync(result.resultFile), true);
  assert.equal(readJson(result.resultFile).status, 'unknown');
});

test('R4 创建接口明确 errno 失败不重试、不匿名验证、不生成可转发记录', async (t) => {
  const { api, root } = makeService(t);
  api.resolveTarget = async () => ({ ok: true, meta: { fs_id: '55', name: 'a.pdf', path: '/a.pdf', size: 4, isdir: false } });
  let posts = 0;
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0, pages: 1 });
  api.getToken = async () => 'fake-token';
  api.postShareSet = async () => { posts += 1; return response({ errno: -1, show_msg: 'quota' }); };
  const v = fakeVerifier(api);
  const result = await api.shareFile(null, { remotePath: '/a.pdf' }, '7', 'abcd');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(posts, 1);
  assert.equal(v.launches, 0);
  assert.equal(fs.existsSync(path.join(root, 'share-list.json')), false);
  assert.equal(readJson(path.join(root, 'share-ledger.json')).length, 1);
  assert.equal(readJson(path.join(root, 'share-ledger.json'))[0].status, 'failed');
});

test('R4 share-dir 两文件一成一败逐条保存；清单只含正反证通过的项', async (t) => {
  const { api, root, logs } = makeService(t);
  const files = [
    { fs_id: '1', name: 'a.txt', path: '/dir/a.txt', size: 3, isdir: false },
    { fs_id: '2', name: 'b.txt', path: '/dir/b.txt', size: 3, isdir: false },
  ];
  api.walkRemote = async () => ({ root: '/dir', recursive: true, files: files.slice(), dirs: [], errors: [], complete: true, concurrency: 4, retries: 1 });
  api.verifyTargetSnapshot = async (_page, meta) => ({ ok: true, meta: { ...meta, fs_id: meta.fsid || meta.fs_id } });
  const shares = [];
  let posts = 0;
  const v = fakeVerifier(api);
  api.fetchShares = async () => ({ errno: 0, complete: true, list: shares.slice(), count: shares.length, pages: 1 });
  api.getToken = async () => 'fake-token';
  api.postShareSet = async (_page, args) => {
    posts += 1;
    if (posts === 2) return response({ errno: -1, show_msg: 'quota' });
    const link = 'https://pan.baidu.com/s/share' + posts;
    const record = { shareid: 'S' + posts, typicalPath: '/dir/a.txt', status: 0, expiredType: 0, lastExpireTime: 0, shortlink: link, passwd: args.pwd };
    shares.push(record);
    v.records.set(link, { pwd: args.pwd });
    return response({ errno: 0, link, shorturl: 'short', shareid: record.shareid, pwd: args.pwd, expiretime: api.now() + 7 * 86400000 });
  };
  const preview = await api.shareDir(null, '/dir', { period: '7' });
  assert.equal(preview.ok, false);
  assert.equal(preview.status, 'need-confirm');
  assert.equal(preview.planned, 2);
  assert.ok(preview.planId);
  assert.equal(posts, 0);
  assert.equal(v.launches, 0);
  const run = await api.shareDir(null, '/dir', { period: '7', yes: true, planId: preview.planId });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'partial');
  assert.equal(run.total, 2);
  assert.equal(run.created, 1);
  assert.equal(run.verified, 1);
  assert.equal(run.failed, 1);
  assert.equal(run.unknown, 0);
  assert.equal(run.negOk, true);
  assert.equal(run.attempts.length, 2);
  assert.equal(run.verifiedItems.length, 1);
  assert.equal(posts, 2);
  assert.equal(v.launches, 1);
  assert.equal(v.closed, 1);
  assert.equal(v.probes.length, 2, '一次错码反证 + 一次正确的正向核验');
  const list = readJson(path.join(root, 'share-list.json'));
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].verified, true);
  const md = fs.readFileSync(path.join(root, 'share-list.md'), 'utf8');
  assert.match(md, /share1/);
  assert.match(md, new RegExp(v.records.get('https://pan.baidu.com/s/share1').pwd));
  assert.equal(md.includes('share2'), false);
  const ledger = readJson(path.join(root, 'share-ledger.json'));
  assert.equal(ledger.length, 2);
  assert.equal(ledger.find((x) => x.status === 'verified').verified, true);
  assert.equal(ledger.find((x) => x.status === 'failed').verified, false);
  const audit = readJson(path.join(root, 'share-results.json'));
  assert.equal(audit.attempts.length, 2);
  assert.equal(run.verifiedItems[0].link, 'https://pan.baidu.com/s/share1');
  assert.equal(logs.join('\n').includes('https://pan.baidu.com/s/share'), false);
});

test('R4 错码反证被当成有效时所有创建项都不算已验证、不进入清单', async (t) => {
  const { api, root } = makeService(t);
  api.walkRemote = async () => ({ root: '/dir', recursive: true, files: [oneFile()], dirs: [], errors: [], complete: true, concurrency: 4, retries: 1 });
  api.verifyTargetSnapshot = async (_page, meta) => ({ ok: true, meta: { ...meta, fs_id: meta.fsid || meta.fs_id } });
  const v = fakeVerifier(api);
  v.verifiedKind = 'verified';
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0, pages: 1 });
  api.getToken = async () => 'fake-token';
  api.postShareSet = async (_page, args) => {
    const link = 'https://pan.baidu.com/s/negative';
    return response({ errno: 0, link, shorturl: 'short', shareid: 'S-n', pwd: args.pwd, expiretime: 0 });
  };
  const preview = await api.shareDir(null, '/dir', { period: '7' });
  const run = await api.shareDir(null, '/dir', { period: '7', yes: true, planId: preview.planId });
  assert.equal(run.ok, false);
  assert.equal(run.negOk, false);
  assert.equal(run.created, 1);
  assert.equal(run.verified, 0);
  assert.equal(run.verifiedItems.length, 0);
  assert.equal(v.launches, 1);
  assert.equal(v.probes.length, 1, '反证未通过时不得继续正例');
  const md = fs.readFileSync(path.join(root, 'share-list.md'), 'utf8');
  assert.equal(md.includes('negative'), false);
  assert.equal(readJson(path.join(root, 'share-list.json')).items.length, 0);
});

test('R4 预览后目标发生变化，旧 planId 不创建任何分享且给出新计划', async (t) => {
  const { api, root } = makeService(t);
  const files = [oneFile()];
  api.walkRemote = async () => ({ root: '/dir', recursive: true, files: files.slice(), dirs: [], errors: [], complete: true, concurrency: 4, retries: 1 });
  let posts = 0;
  api.postShareSet = async () => { posts += 1; return response({ errno: -1 }); };
  api.fetchShares = async () => ({ errno: 0, complete: true, list: [], count: 0, pages: 1 });
  api.getToken = async () => 'fake-token';
  const preview = await api.shareDir(null, '/dir', { period: '7' });
  files.push({ fs_id: '2', name: 'changed.txt', path: '/dir/changed.txt', size: 9, isdir: false });
  const stale = await api.shareDir(null, '/dir', { period: '7', yes: true, planId: preview.planId });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 'need-confirm');
  assert.equal(stale.reason, 'plan-stale');
  assert.notEqual(stale.planId, preview.planId);
  assert.equal(stale.planned, 2);
  assert.equal(posts, 0);
  assert.equal(fs.existsSync(path.join(root, 'share-ledger.json')), false);
});

test('R4 单条也要先预览确认；不完整扫描不建计划，完整空目录才空成功', async (t) => {
  const { api } = makeService(t);
  let posts = 0;
  api.postShareSet = async () => { posts += 1; return response({ errno: -1 }); };
  api.walkRemote = async () => ({ root: '/dir', recursive: true, files: [oneFile()], dirs: [], errors: [], complete: true, concurrency: 4, retries: 1 });
  const one = await api.shareDir(null, '/dir', { period: '7' });
  assert.equal(one.status, 'need-confirm');
  assert.equal(one.planned, 1);
  assert.equal(posts, 0);

  const second = makeService(t);
  second.api.walkRemote = async () => ({ root: '/dir', recursive: true, files: [oneFile()], dirs: [], errors: [{ dir: '/dir', reason: 'request-failed' }], complete: false, concurrency: 4, retries: 1 });
  const blocked = await second.api.shareDir(null, '/dir', { period: '7' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'scan-incomplete');
  assert.equal(second.api.plans.all().length, 0);
  second.api.walkRemote = async () => ({ root: '/dir', recursive: true, files: [], dirs: [], errors: [], complete: true, concurrency: 4, retries: 1 });
  const empty = await second.api.shareDir(null, '/dir', { period: '7' });
  assert.equal(empty.ok, true);
  assert.equal(empty.status, 'empty');
  assert.equal(empty.total, 0);
  assert.equal(second.api.plans.all().length, 0);
});

test('R4 分享有效期只接受 1/7/30/365/0，非法值在扫描和创建前拒绝', async (t) => {
  const { api } = makeService(t);
  let walked = 0;
  api.walkRemote = async () => { walked += 1; return { complete: true, files: [] }; };
  const result = await api.shareDir(null, '/dir', { period: '2' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-period');
  assert.equal(walked, 0);
});
