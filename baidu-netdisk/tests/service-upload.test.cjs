'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeService, readJson, writeText } = require('./support/fakes.cjs');

function fakeUpload(api, opts = {}) {
  const entries = (opts.initial || []).map((x) => ({ ...x }));
  const calls = { list: 0, nav: 0, submit: 0, find: 0, ensure: 0 };
  const navs = [];
  let next = 900;
  let currentDir = null;
  api.apiListAll = async (_page, dir) => {
    calls.list += 1;
    if (opts.incomplete) return { errno: 0, complete: false, reason: 'capped', files: [], list: [] };
    const files = entries.map((e) => ({ ...e, path: dir === '/' ? '/' + e.name : dir + '/' + e.name }));
    return { errno: 0, complete: true, reason: 'short-page', count: files.length, list: files, files };
  };
  api.gotoRemoteDir = async (_page, dir) => {
    calls.nav += 1;
    navs.push(dir);
    currentDir = dir;
    if (opts.nav) return opts.nav(dir);
    return { ok: true, target: dir, path: dir, ready: true, rows: entries.length };
  };
  // 这些用例隔离传输/ID 证据层；视图由专门真实回调测试覆盖。导航桩必须给出与导航目标一致的可见行证据。
  api.readUiState = async () => ({
    ready: true, categoryReady: true, directoryReady: true, uploadReady: true,
    path: currentDir, names: entries.map((entry) => entry.name),
  });
  api.findUploadInput = async () => {
    calls.find += 1;
    if (opts.noInput) return null;
    return {
      setInputFiles: async (file) => {
        calls.submit += 1;
        if (opts.throwSubmit) throw new Error('simulated upload transport error');
        if (opts.onSubmit) await opts.onSubmit({
          file, entries, calls,
          add(name, size) {
            const id = String(next++);
            entries.push({ fs_id: id, name, size, isdir: false });
            return id;
          },
        });
      },
    };
  };
  return { entries, calls, navs };
}

test('R5 空目录仍实际导航并上传，新 ID 才验证成功', async (t) => {
  const { api, root } = makeService(t);
  const h = fakeUpload(api, {
    onSubmit({ file, add }) { add(path.basename(file), fs.statSync(file).size); },
  });
  const local = path.join(root, 'local', 'empty.txt');
  writeText(local, 'hello');
  const result = await api.uploadFile({}, null, local, '/target');
  assert.equal(result.ok, true);
  assert.equal(result.status, 'verified');
  assert.equal(result.newId, '900');
  assert.equal(result.actualDir, '/target');
  assert.equal(h.calls.nav, 1);
  assert.deepEqual(h.navs, ['/target']);
  assert.equal(h.calls.submit, 1);
  const ledger = readJson(path.join(root, 'upload-ledger.json'));
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].status, 'verified');
});

test('R5 强制覆盖也只接受本次新增 ID，旧同名不算成功', async (t) => {
  const { api, root } = makeService(t);
  const local = path.join(root, 'local', 'same.txt');
  writeText(local, 'hello');
  const withNew = fakeUpload(api, {
    initial: [{ fs_id: '1', name: 'same.txt', size: 5, isdir: false }],
    onSubmit({ file, add }) { add(path.basename(file), 5); },
  });
  const ok = await api.uploadFile({}, null, local, '/target', true);
  assert.equal(ok.ok, true);
  assert.equal(ok.newId, '900');
  assert.equal(ok.existingId, '1');
  assert.notEqual(ok.newId, ok.existingId);
  assert.equal(withNew.calls.submit, 1);

  const second = makeService(t);
  const noNew = fakeUpload(second.api, {
    initial: [{ fs_id: '1', name: 'same.txt', size: 5, isdir: false }],
  });
  const unknown = await second.api.uploadFile({}, null, local, '/target', true);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.newId == null, true);
  assert.equal(unknown.existingId, '1');
  assert.equal(noNew.calls.submit, 1);
});

test('R5 同名冲突默认预检阻断，不导航也不提交', async (t) => {
  const { api, root } = makeService(t);
  const local = path.join(root, 'local', 'same.txt');
  writeText(local, 'hello');
  const h = fakeUpload(api, { initial: [{ fs_id: '1', name: 'same.txt', size: 5, isdir: false }] });
  const result = await api.uploadFile({}, null, local, '/target', false);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'conflict');
  assert.equal(result.existingId, '1');
  assert.equal(h.calls.nav, 0);
  assert.equal(h.calls.submit, 0);
});

test('R5 导航不匹配或专用控件未就绪时不提交上传', async (t) => {
  const { api, root } = makeService(t);
  const local = path.join(root, 'local', 'new.txt');
  writeText(local, 'hello');
  const mismatch = fakeUpload(api, { nav: () => ({ ok: false, reason: 'nav-mismatch', path: '/other', ready: true, rows: 1 }) });
  const badNav = await api.uploadFile(null, null, local, '/target');
  assert.equal(badNav.ok, false);
  assert.equal(badNav.reason, 'nav-mismatch');
  assert.equal(mismatch.calls.submit, 0);

  const other = makeService(t);
  const missing = fakeUpload(other.api, { noInput: true });
  const noInput = await other.api.uploadFile(null, null, local, '/target');
  assert.equal(noInput.ok, false);
  assert.equal(noInput.reason, 'upload-input-not-found');
  assert.equal(missing.calls.submit, 0);
});

test('R5 提交异常只尝试一次，超时保持 unknown 不误报', async (t) => {
  const { api, root } = makeService(t);
  const local = path.join(root, 'local', 'new.txt');
  writeText(local, 'hello');
  const h = fakeUpload(api, { throwSubmit: true });
  const result = await api.uploadFile(null, null, local, '/target');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'unknown');
  assert.equal(result.reason, 'submit-failed');
  assert.equal(h.calls.submit, 1);
  assert.ok(h.calls.list > 1, '超时前应观察列表');
});

test('R5 改名、尺寸不符或多个新同名候选均不冒认成功', async (t) => {
  for (const variant of ['renamed', 'size', 'multiple']) {
    await t.test(variant, async (st) => {
      const { api, root } = makeService(st);
      const local = path.join(root, 'local', 'a.txt');
      writeText(local, 'hello');
      const h = fakeUpload(api, {
        onSubmit({ add, entries }) {
          if (variant === 'renamed') add('a(1).txt', 5);
          else if (variant === 'size') add('a.txt', 9);
          else {
            entries.push({ fs_id: '951', name: 'a.txt', size: 5, isdir: false });
            entries.push({ fs_id: '952', name: 'a.txt', size: 5, isdir: false });
          }
        },
      });
      const result = await api.uploadFile(null, null, local, '/target');
      assert.equal(result.ok, false);
      assert.notEqual(result.status, 'verified');
      assert.equal(result.newId == null, true);
      assert.equal(h.calls.submit, 1);
      assert.equal(result.reason, variant === 'renamed' ? 'renamed' : (variant === 'size' ? 'size-mismatch' : 'ambiguous-new-id'));
    });
  }
});

test('R5 uploadDir 两文件进入同一空目录都新增，不因 rows=0 跳过第二组', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '111');
  writeText(path.join(localDir, 'two.txt'), '2222');
  const h = fakeUpload(api, {
    onSubmit({ file, add }) { add(path.basename(file), fs.statSync(file).size); },
  });
  api.ensureRemoteDir = async (_page, dir) => { h.calls.ensure += 1; return { ok: true, path: dir }; };
  const result = await api.uploadDir(null, null, localDir, '/dest');
  assert.equal(result.ok, true);
  assert.equal(result.total, 2);
  assert.equal(result.done, 2);
  assert.equal(result.failed, 0);
  assert.equal(h.calls.ensure, 1);
  assert.equal(h.calls.submit, 2);
  assert.equal(h.calls.nav, 2);
  assert.deepEqual(h.entries.map((e) => e.name).sort(), ['one.txt', 'two.txt']);
});

test('R5 目录列表不完整时 uploadDir 不创建也不提交', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '1');
  const h = fakeUpload(api, { incomplete: true });
  let ensured = 0;
  api.ensureRemoteDir = async () => { ensured += 1; return { ok: true, path: '/dest' }; };
  const result = await api.uploadDir(null, null, localDir, '/dest');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'incomplete-listing');
  assert.equal(ensured, 0);
  assert.equal(h.calls.submit, 0);
});

test('第六轮 uploadDir 目标根目录不存在(errno -9)时创建、重新列举并上传', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '111');
  writeText(path.join(localDir, 'two.txt'), '2222');
  const h = fakeUpload(api, {
    onSubmit({ file, add }) { add(path.basename(file), fs.statSync(file).size); },
  });
  let exists = false;
  let creates = 0;
  const originalList = api.apiListAll;
  api.apiListAll = async (page, dir) => {
    if (dir === '/fresh-root' && !exists) {
      return { errno: -9, complete: false, reason: 'api-error', files: [], list: [] };
    }
    return originalList(page, dir);
  };
  api.ensureRemoteDir = async (_page, dir) => {
    h.calls.ensure += 1;
    if (dir === '/fresh-root' && !exists) { exists = true; creates += 1; }
    return { ok: true, path: dir };
  };
  const result = await api.uploadDir(null, null, localDir, '/fresh-root');
  assert.equal(result.ok, true);
  assert.equal(result.total, 2);
  assert.equal(result.done, 2);
  assert.equal(result.failed, 0);
  assert.equal(creates, 1, '目标不存在时应创建一次根目录');
  assert.equal(h.calls.ensure, 1, '创建后重新列举再上传，不再重复 ensure');
  assert.equal(h.calls.submit, 2);
  assert.deepEqual(h.entries.map((e) => e.name).sort(), ['one.txt', 'two.txt']);
});

test('第六轮 uploadDir 其他接口错误仍阻断，不创建不上传', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '1');
  const h = fakeUpload(api, {
    onSubmit({ file, add }) { add(path.basename(file), fs.statSync(file).size); },
  });
  api.apiListAll = async () => ({ errno: -1, complete: false, reason: 'api-error', files: [], list: [] });
  let ensured = 0;
  api.ensureRemoteDir = async () => { ensured += 1; return { ok: true, path: '/dest' }; };
  const result = await api.uploadDir(null, null, localDir, '/dest');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'incomplete-listing');
  assert.equal(ensured, 0);
  assert.equal(h.calls.submit, 0);
});

test('第六轮 uploadDir 创建根目录后重新列举不完整仍阻断且零上传', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '1');
  const h = fakeUpload(api);
  let exists = false;
  let ensured = 0;
  api.apiListAll = async (_page, dir) => {
    if (dir === '/fresh' && !exists) return { errno: -9, complete: false, reason: 'api-error', files: [], list: [] };
    if (dir === '/fresh') return { errno: 0, complete: false, reason: 'capped', files: [], list: [] };
    return { errno: 0, complete: true, files: [], list: [] };
  };
  api.ensureRemoteDir = async (_page, dir) => {
    ensured += 1;
    if (dir === '/fresh') exists = true;
    return { ok: true, path: dir };
  };
  const result = await api.uploadDir(null, null, localDir, '/fresh');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'incomplete-listing');
  assert.equal(ensured, 1);
  assert.equal(h.calls.submit, 0);
});

test('第六轮 uploadDir 创建根目录失败时阻断且零上传', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '1');
  const h = fakeUpload(api);
  api.apiListAll = async () => ({ errno: -9, complete: false, reason: 'api-error', files: [], list: [] });
  let ensured = 0;
  api.ensureRemoteDir = async () => { ensured += 1; return { ok: false, reason: 'create-dir-failed' }; };
  const result = await api.uploadDir(null, null, localDir, '/fresh');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'create-dir-failed');
  assert.equal(ensured, 1);
  assert.equal(h.calls.submit, 0);
});

test('第六轮 uploadDir 目标已存在时不调用 createDir', async (t) => {
  const { api, root } = makeService(t);
  const localDir = path.join(root, 'local');
  writeText(path.join(localDir, 'one.txt'), '1');
  const h = fakeUpload(api, {
    onSubmit({ file, add }) { add(path.basename(file), fs.statSync(file).size); },
  });
  let creates = 0;
  api.createDir = async () => { creates += 1; return { json: { errno: 0 } }; };
  const originalList = api.apiListAll;
  api.apiListAll = async (page, dir) => {
    if (dir === '/') {
      const files = [{ fs_id: 'dir-exists', name: 'exists', isdir: true, size: 0, path: '/exists' }];
      return { errno: 0, complete: true, reason: 'short-page', files, list: files };
    }
    return originalList(page, dir);
  };
  const result = await api.uploadDir(null, null, localDir, '/exists');
  assert.equal(result.ok, true);
  assert.equal(creates, 0);
  assert.equal(h.calls.submit, 1);
});
