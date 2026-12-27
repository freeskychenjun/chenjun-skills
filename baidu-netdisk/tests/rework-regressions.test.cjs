'use strict';

// 独立验收返工：走真实的 CLI → service → core 路径；只替换浏览器/接口/时钟边界。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { makeService } = require('./support/fakes.cjs');
const { runCli } = require('../scripts/pan.cjs');

function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-rework-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createPanService({ root });
  service.log = () => {};
  service.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  const page = { goto: async () => null };
  const context = {
    pages: () => [page], cookies: async () => [{ name: 'BDUSS', value: 'fake-session' }],
    close: async () => {},
  };
  const out = [];
  const err = [];
  let launched = 0;
  let made = 0;
  return {
    root, service, out, err,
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

const meta = (id, name, remoteDir = '/docs') => ({
  fs_id: String(id), name, path: (remoteDir === '/' ? '' : remoteDir) + '/' + name, size: 5, isdir: false,
});

test('复核：CLI resolve 依据实际 service.reason 区分歧义/未找到并退出 5', async (t) => {
  for (const fixture of [
    { files: [meta('11', 'same.txt'), meta('12', 'same.txt')], reason: 'ambiguous' },
    { files: [], reason: 'not-found' },
  ]) {
    const h = harness(t);
    h.service.apiSearch = async () => ({ errno: 0, pages: 1, capped: false, list: fixture.files });
    // 旧的全盘扫描路径若真的走向父目录核对，也只能看到空列表；新路径对歧义/未找到不进核对。
    h.service.apiListAll = async () => ({ errno: 0, complete: true, pages: 1, count: 0, files: [], dir: '/' });
    const r = await runCli(['resolve', 'same.txt', '--json'], h.deps);
    assert.equal(r.exitCode, 5, fixture.reason);
    assert.equal(r.exitCode, 5, 'CLI exitCode');
    const value = JSON.parse(h.out.at(-1));
    assert.equal(value.reason, fixture.reason);
    assert.equal(value.exitCode, 5);
    assert.equal(h.launched, 1, '真实连接仍启动一次模拟浏览器');
  }
});

test('复核：多关键词解析逐词走索引、本地 AND 去重，只核对命中父目录', async (t) => {
  const { api } = makeService(t);
  const wanted = { ...meta('11', 'alpha report.pdf'), size: 9, server_mtime: 123 };
  const partial = { ...meta('12', 'alpha notes.txt'), size: 9 };
  const other = { ...meta('13', 'report only.txt', '/other'), size: 9 };
  const searches = [];
  const listings = [];
  api.apiSearch = async (_page, keyword, dir) => {
    searches.push([keyword, dir]);
    return keyword === 'alpha'
      ? { errno: 0, pages: 1, capped: false, list: [wanted, wanted, partial] }
      : { errno: 0, pages: 1, capped: false, list: [wanted, other] };
  };
  api.apiListAll = async (_page, dir) => {
    listings.push(dir);
    return { errno: 0, complete: true, pages: 1, count: 1, files: [wanted], dir };
  };
  const result = await api.resolveTarget(null, { keyword: 'alpha report' });
  assert.equal(result.ok, true);
  assert.equal(String(result.meta.fs_id), '11');
  assert.deepEqual(searches, [['alpha', '/'], ['report', '/']], '每词仅索引请求一次，不在全盘逐目录列举');
  assert.deepEqual(listings, ['/docs'], '唯一本地 AND 命中后才读所在父目录核对 ID/快照');
});

test('复核：索引满页/截断时即使召回候选，shareFile 也不核对父目录、不创建分享', async (t) => {
  const { api } = makeService(t);
  const candidate = meta('11', 'alpha.txt');
  let searches = 0;
  let listings = 0;
  let fetches = 0;
  let posts = 0;
  api.apiSearch = async () => {
    searches += 1;
    return { errno: 0, pages: 20, capped: true, list: [candidate] };
  };
  api.apiListAll = async () => { listings += 1; throw new Error('must-not-list-after-capped-index'); };
  api.fetchShares = async () => { fetches += 1; throw new Error('must-not-fetch-shares-after-capped-index'); };
  api.shareByFsid = async () => { posts += 1; throw new Error('must-not-post-after-capped-index'); };
  const result = await api.shareFile(null, { keyword: 'alpha.txt' }, '7', 'Ab12', {});
  assert.equal(result.ok, false);
  assert.equal(result.submitted, false);
  assert.equal(result.reason, 'incomplete-index');
  assert.equal(searches, 1);
  assert.equal(listings, 0, '不查根目录、不查父目录');
  assert.equal(fetches, 0, '不进入创建前分享清单阶段');
  assert.equal(posts, 0, '不触达 /share/set');
});

test('复核：父目录出现同名不同 ID 时，即使索引仅召回一个也拒绝解析', async (t) => {
  const { api } = makeService(t);
  const first = meta('1', 'same.txt');
  const shadow = meta('2', 'same.txt');
  let posts = 0;
  api.apiSearch = async () => ({ errno: 0, pages: 1, capped: false, list: [first] });
  api.apiListAll = async () => ({ errno: 0, complete: true, pages: 1, count: 2, files: [first, shadow] });
  api.shareByFsid = async () => { posts += 1; throw new Error('must-not-post-ambiguous-name'); };
  const result = await api.resolveTarget(null, { keyword: 'same.txt' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'target-ambiguous-name');
  const shared = await api.shareFile(null, { keyword: 'same.txt' }, '7', 'Ab12', {});
  assert.equal(shared.ok, false);
  assert.equal(shared.submitted, false);
  assert.equal(posts, 0);
});

test('复核：索引同路径不同 ID 不被错误去重成一个候选', async (t) => {
  const { api } = makeService(t);
  const first = { fs_id: 31, server_filename: 'same.txt', path: '/docs/same.txt', size: 5, isdir: 0 };
  const second = { ...first, fs_id: 32 };
  api.getToken = async () => 'fake-token';
  api.requestJson = async () => ({ httpStatus: 200, json: { errno: 0, list: [first, second], has_more: false } });
  const found = await api.apiSearch(null, 'same');
  assert.equal(found.errno, 0);
  assert.equal(found.list.length, 2, '身份键包含 fs_id，不能只用 path 覆盖冲突项');
  assert.deepEqual(found.list.map((x) => String(x.fs_id)).sort(), ['31', '32']);
  assert.deepEqual(found.list.map((x) => x.path), ['/docs/same.txt', '/docs/same.txt'],
    '去重身份键不能污染返回给父目录复核的真实路径');
  assert.ok(found.list.every((x) => !String(x.path).includes('\0')));
});

test('复核：真实索引产物经父目录快照可解析，缺稳定身份的条目使召回不完整', async (t) => {
  const { api } = makeService(t);
  const file = { fs_id: 41, server_filename: 'alpha-beta.txt', path: '/docs/alpha-beta.txt', size: 8, isdir: 0 };
  api.getToken = async () => 'fake-token';
  api.requestJson = async (_page, rawUrl) => {
    const url = new URL(rawUrl, 'https://pan.baidu.com');
    assert.equal(url.pathname, '/api/search');
    const key = url.searchParams.get('key');
    return { httpStatus: 200, json: { errno: 0, list: key === 'alpha' || key === 'beta' ? [{ ...file }] : [], has_more: false } };
  };
  let parentChecks = 0;
  api.apiListAll = async (_page, dir) => {
    parentChecks += 1;
    assert.equal(dir, '/docs');
    return { errno: 0, complete: true, dir, count: 1, files: [{ ...file, name: file.server_filename }] };
  };
  const found = await api.findTargets(null, 'alpha beta');
  assert.equal(found.capped, false);
  assert.equal(found.exact.length, 0);
  assert.equal(found.matched.length, 1);
  assert.equal(found.matched[0].path, '/docs/alpha-beta.txt');
  const resolved = await api.resolveTarget(null, { keyword: 'alpha beta' });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.meta.fs_id, '41');
  assert.equal(resolved.meta.path, '/docs/alpha-beta.txt');
  assert.equal(parentChecks, 1, '找到唯一候选后只核对实际父目录，不整盘遍历');

  api.requestJson = async () => ({ httpStatus: 200, json: { errno: 0, list: [{ path: '/docs/no-id.txt', server_filename: 'no-id.txt', isdir: 0 }], has_more: false } });
  const malformed = await api.apiSearch(null, 'no-id');
  assert.equal(malformed.capped, true, '缺 fs_id 的索引项不能被默默丢弃后宣称完整');
  assert.equal((await api.findTargets(null, 'no-id')).capped, true);
});

test('复核：--help 是只读预检，不创建服务；--help --json 仍只输出一个对象', async (t) => {
  const plain = harness(t);
  const help = await runCli(['--help'], plain.deps);
  assert.equal(help.exitCode, 0);
  assert.match(plain.out.join('\n'), /百度网盘 CLI/);
  assert.equal(plain.made, 0);
  assert.equal(plain.launched, 0);

  const machine = harness(t);
  const helpJson = await runCli(['--help', '--json'], machine.deps);
  assert.equal(helpJson.exitCode, 0);
  assert.equal(machine.out.length, 1);
  const value = JSON.parse(machine.out[0]);
  assert.equal(value.help, true);
  assert.equal(value.exitCode, 0);
  assert.equal(machine.made, 0);
});

test('复核：遍历并发只预检 1/2/4/8，非法 3/5/0/9 在服务启动前退出 2', async (t) => {
  for (const value of ['3', '5', '0', '9']) {
    const h = harness(t);
    const r = await runCli(['search-dir', '/docs', 'alpha', '--concurrency=' + value, '--json'], h.deps);
    assert.equal(r.exitCode, 2, 'concurrency=' + value);
    const parsed = JSON.parse(h.out.at(-1));
    assert.equal(parsed.reason, 'invalid-concurrency');
    assert.equal(h.made, 0);
    assert.equal(h.launched, 0);
  }
  for (const value of ['1', '2', '4', '8']) {
    const h = harness(t);
    let seen = null;
    h.service.walkRemote = async (...args) => {
      seen = args;
      return { complete: true, files: [], dirs: ['/docs'], errors: [] };
    };
    const r = await runCli(['search-dir', '/docs', 'alpha', '--concurrency=' + value, '--json'], h.deps);
    assert.equal(r.exitCode, 4, '允许的并发档 ' + value);
    assert.equal(seen[3].concurrency, Number(value));
  }
});

test('复核：upload-dir 失败混未知/部分成功须退出 8，纯失败仍退出 6', async (t) => {
  const cases = [
    { result: { ok: false, status: 'partial', total: 2, done: 0, skipped: 0, failed: 1, unknown: 1 }, expected: 8 },
    { result: { ok: false, status: 'partial', total: 2, done: 1, skipped: 0, failed: 1, unknown: 0 }, expected: 8 },
    { result: { ok: false, status: 'partial', total: 1, done: 0, skipped: 0, failed: 1, unknown: 0 }, expected: 6 },
  ];
  for (const fixture of cases) {
    const h = harness(t);
    h.service.uploadDir = async () => fixture.result;
    const r = await runCli(['upload-dir', 'ignored-local-dir', '/docs', '--json'], h.deps);
    assert.equal(r.exitCode, fixture.expected, JSON.stringify(fixture.result));
  }
});

test('复核：share-cancel 已提交未核实必须退出 8 而非只读失败 6', async (t) => {
  const h = harness(t);
  h.service.cancelShares = async () => ({
    ok: false, status: 'submitted-unverified', submitted: true, planned: 1,
    cancelled: 0, accepted: true, listVerified: false, reason: 'verification-list-incomplete',
  });
  const r = await runCli(['share-cancel', '12', '--yes', '--plan=c1', '--json'], h.deps);
  assert.equal(r.exitCode, 8);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.status, 'submitted-unverified');
  assert.equal(value.submitted, true);
  assert.equal(value.exitCode, 8);
});
