'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeService, readJson, writeText, listPartFiles } = require('./support/fakes.cjs');

function walkOf(files, complete = true) {
  return { root: '/', recursive: true, files, dirs: [], errors: [], complete, reason: complete ? 'short-page' : 'request-failed', concurrency: 4, retries: 1 };
}

test('R3 根列表失败时 download-dir 不得按空盘成功', async (t) => {
  const { api, root } = makeService(t);
  let downloads = 0;
  api.walkRemote = async () => walkOf([], false);
  api.performDownloadToFile = async () => { downloads += 1; };
  const dest = path.join(root, 'downloads');
  const result = await api.downloadDir({}, null, '/', dest);
  assert.equal(result.ok, false);
  assert.equal(result.scanComplete, false);
  assert.equal(result.done, 0);
  assert.equal(result.total, 0);
  assert.equal(downloads, 0);
});

test('R3 完整扫描且确实没有文件时 download-dir 才成功空结果', async (t) => {
  const { api, root } = makeService(t);
  api.walkRemote = async () => walkOf([]);
  const result = await api.downloadDir({}, null, '/', path.join(root, 'downloads'));
  assert.equal(result.ok, true);
  assert.equal(result.total, 0);
  assert.equal(result.done, 0);
  assert.equal(result.scanComplete, true);
});

test('R3 临时下载校验通过才提交，且不覆盖既有文件', async (t) => {
  const { api, root } = makeService(t);
  const dest = path.join(root, 'downloads');
  const meta = { fs_id: '11', name: 'a.bin', size: 4, path: '/sub/a.bin', isdir: false };
  api.walkRemote = async () => walkOf([meta]);
  api.gotoRemoteDir = async () => ({ ok: true, path: '/sub', target: '/sub', ready: true, rows: 1 });
  let performCalls = 0;
  api.performDownloadToFile = async (_ctx, _page, _meta, tmp) => {
    performCalls += 1;
    writeText(tmp, 'GOOD');
    return { ok: true };
  };
  const existing = path.join(dest, 'sub', 'a.bin');
  writeText(existing, 'OLD');
  const blocked = await api.downloadDir({}, null, '/', dest);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.failed, 1);
  assert.equal(blocked.done, 0);
  assert.equal(performCalls, 0);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'OLD');

  const skipped = await api.downloadDir({}, null, '/', dest, { skipExisting: true });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.done, 0);
  assert.equal(performCalls, 0);

  fs.rmSync(existing);
  const good = await api.downloadDir({}, null, '/', dest);
  assert.equal(good.ok, true);
  assert.equal(good.done, 1);
  assert.equal(performCalls, 1);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'GOOD');
  assert.deepEqual(listPartFiles(dest), []);
  const ledger = readJson(path.join(root, 'download-ledger.json'));
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].status, 'done');
});

test('R3 临时文件大小不符不落盘、既有目标不被覆盖且清理 .part', async (t) => {
  const { api, root } = makeService(t);
  const dest = path.join(root, 'downloads');
  const metas = [
    { fs_id: '12', name: 'new.bin', size: 10, path: '/sub/new.bin', isdir: false },
    { fs_id: '13', name: 'old.bin', size: 10, path: '/sub/old.bin', isdir: false },
  ];
  api.walkRemote = async () => walkOf(metas);
  api.gotoRemoteDir = async () => ({ ok: true, path: '/sub', ready: true, rows: 2 });
  const old = path.join(dest, 'sub', 'old.bin');
  let raceWroteTarget = false;
  // Simulate another local process creating the target between precheck and commit.
  api.performDownloadToFile = async (_ctx, _page, meta, tmp) => {
    if (meta.name === 'new.bin') {
      writeText(tmp, 'SHORT');
    } else {
      writeText(tmp, 'BAD!!!!!!!');
      writeText(old, 'RACE');
      raceWroteTarget = true;
    }
    return { ok: true };
  };
  const result = await api.downloadDir({}, null, '/', dest);
  assert.equal(result.ok, false);
  assert.equal(result.done, 0);
  assert.equal(result.failed, 2);
  assert.equal(fs.existsSync(path.join(dest, 'sub', 'new.bin')), false);
  assert.equal(raceWroteTarget, true);
  assert.equal(fs.readFileSync(old, 'utf8'), 'RACE');
  assert.deepEqual(listPartFiles(dest), []);
  assert.equal(fs.existsSync(path.join(root, '.downloads-tmp')), false);
});

test('R3 目标导航不匹配时该组不下载；真实空行目录仍允许下载', async (t) => {
  const { api, root } = makeService(t);
  const dest = path.join(root, 'downloads');
  const meta = { fs_id: '14', name: 'ok.bin', size: 4, path: '/sub/ok.bin', isdir: false };
  api.walkRemote = async () => walkOf([meta]);
  let performCalls = 0;
  api.performDownloadToFile = async (_ctx, _page, _meta, tmp) => {
    performCalls += 1;
    writeText(tmp, 'GOOD');
    return { ok: true };
  };
  api.gotoRemoteDir = async () => ({ ok: false, reason: 'nav-mismatch', path: '/elsewhere', ready: true, rows: 1 });
  const bad = await api.downloadDir({}, null, '/', dest);
  assert.equal(bad.ok, false);
  assert.equal(bad.done, 0);
  assert.equal(bad.failed, 1);
  assert.equal(performCalls, 0);

  api.gotoRemoteDir = async () => ({ ok: true, path: '/sub', ready: true, rows: 0 });
  const rowZero = await api.downloadDir({}, null, '/', dest);
  assert.equal(rowZero.ok, true);
  assert.equal(rowZero.done, 1);
  assert.equal(performCalls, 1);
});

test('R1 downloadFile 候选截断/歧义/目标变化均不触达下载', async (t) => {
  const { api, root } = makeService(t);
  const meta = { fs_id: '21', name: 'same.txt', size: 4, path: '/same.txt', isdir: false };
  let downloads = 0;
  api.performDownloadToFile = async () => { downloads += 1; };
  api.findTargets = async () => ({ capped: true, exact: [meta], reason: 'capped' });
  const capped = await api.downloadFile({}, null, { keyword: 'same.txt' }, path.join(root, 'd'));
  assert.equal(capped.ok, false);
  assert.equal(capped.reason, 'incomplete-index');
  assert.equal(downloads, 0);

  api.findTargets = async () => ({ capped: false, exact: [meta, { ...meta, fs_id: '22', path: '/b/same.txt' }], reason: 'ambiguous' });
  const ambiguous = await api.downloadFile({}, null, { keyword: 'same.txt' }, path.join(root, 'd'));
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.equal(downloads, 0);

  api.findTargets = undefined;
  let listCalls = 0;
  api.apiListAll = async () => {
    listCalls += 1;
    return { errno: 0, complete: true, files: [{ ...meta, size: listCalls === 1 ? 4 : 5 }], count: 1 };
  };
  const changed = await api.downloadFile({}, null, { remotePath: '/same.txt' }, path.join(root, 'd'));
  assert.equal(changed.ok, false);
  assert.equal(changed.reason, 'target-changed');
  assert.equal(downloads, 0);
});

test('R1 精确远端路径列表不完整时解析即阻断', async (t) => {
  const { api } = makeService(t);
  api.apiListAll = async () => ({ errno: 0, complete: false, files: [{ fs_id: '1', name: 'a.txt', isdir: false }], errors: [{ dir: '/', reason: 'request-failed' }] });
  const result = await api.resolveTarget(null, { remotePath: '/a.txt' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'incomplete-listing');
});
