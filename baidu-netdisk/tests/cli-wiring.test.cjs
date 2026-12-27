'use strict';

// 这些测试只替换浏览器边界；解析、确认、退出码、结果文件与脱敏都走实际 CLI。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { runCli } = require('../scripts/pan.cjs');

function harness(t, session = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createPanService({ root });
  service.log = () => {};
  service.checkSession = async () => session || { ok: true, status: 'authenticated', authenticated: true, empty: false };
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
    root, service, page, out, err,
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

test('CLI 参数错误在启动浏览器或创建数据服务前返回 2，--json 也只有一个对象', async (t) => {
  const h = harness(t);
  const bad = [
    ['share-dir', '/docs', '--period=3', '--yes'],
    ['share-cancel', '12', '--plan'],
    ['shares', '--expiring=soon'],
    ['upload', 'x', '/docs', '--bogus'],
  ];
  for (const argv of bad) {
    const r = await runCli([...argv, '--json'], h.deps);
    assert.equal(r.exitCode, 2, argv.join(' '));
    assert.equal(h.launched, 0);
    assert.equal(h.made, 0);
    assert.equal(h.out.length, bad.indexOf(argv) + 1);
    const parsed = JSON.parse(h.out.at(-1));
    assert.equal(parsed.status, 'invalid-argument');
    assert.equal(parsed.exitCode, 2);
  }
});

test('CLI login 只给登录提示，不启动任何浏览器', async (t) => {
  const h = harness(t);
  const r = await runCli(['login'], h.deps);
  assert.equal(r.exitCode, 0);
  assert.equal(h.launched, 0);
  assert.match(h.out.join('\n'), /login|pan-login-headed|登录/i);
});

test('CLI upload-dir 保留省略目标目录的旧语法且不虚报未接线的并发选项', async (t) => {
  const h = harness(t);
  let received = null;
  h.service.uploadDir = async (...args) => {
    received = args;
    return { ok: true, status: 'ok', total: 0, done: 0, skipped: 0, failed: 0, unknown: 0 };
  };
  const ok = await runCli(['upload-dir', 'relative-local-dir', '--json'], h.deps);
  assert.equal(ok.exitCode, 0);
  assert.equal(received[3], '/');
  const bad = harness(t);
  const rejected = await runCli(['upload-dir', 'relative-local-dir', '--concurrency=2', '--json'], bad.deps);
  assert.equal(rejected.exitCode, 2);
  assert.equal(bad.launched, 0);
  assert.equal(bad.made, 0);
});

test('CLI verify 使用只读 API 结果区分可用空盘与未登录', async (t) => {
  const empty = harness(t, { ok: true, status: 'authenticated-empty', authenticated: true, empty: true });
  const yes = await runCli(['verify', '--json'], empty.deps);
  assert.equal(yes.exitCode, 0);
  assert.equal(JSON.parse(empty.out[0]).status, 'authenticated-empty');
  const out = harness(t, { ok: false, status: 'logged-out', authenticated: false });
  const no = await runCli(['verify', '--json'], out.deps);
  assert.equal(no.exitCode, 3);
  assert.equal(JSON.parse(out.out[0]).status, 'logged-out');
});

test('CLI list 走 listDirectory、保留分类提示并以 JSON 单对象输出', async (t) => {
  const h = harness(t);
  let got = null;
  h.service.listDirectory = async (_page, _ctx, category) => {
    got = category;
    return { ok: true, status: 'ok', scanComplete: true, files: [{ name: 'alpha.txt', fs_id: '1' }], total: 1, source: 'api-pages' };
  };
  const r = await runCli(['list', 'video', '--json'], h.deps);
  assert.equal(r.exitCode, 0);
  assert.equal(got, 'video');
  assert.equal(h.launched, 1);
  assert.equal(h.out.length, 1);
  const value = JSON.parse(h.out[0]);
  assert.equal(value.command, 'list');
  assert.equal(value.total, 1);
  assert.equal(value.files[0].name, 'alpha.txt');
});

test('CLI search-dir 扫描不全仍写已知结果，但退出 6 且不能标正常', async (t) => {
  const h = harness(t);
  h.service.walkRemote = async () => ({
    complete: false, files: [{ name: 'alpha.txt', path: '/docs/alpha.txt', fs_id: '1', isdir: false, size: 2 }],
    dirs: ['/docs'], errors: [{ dir: '/docs/locked', reason: 'api-error' }],
  });
  const r = await runCli(['search-dir', '/docs', 'alpha', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  assert.equal(h.out.length, 1);
  const value = JSON.parse(h.out[0]);
  assert.equal(value.command, 'search-dir');
  assert.equal(value.status, 'scan-incomplete');
  assert.equal(value.scanComplete, false);
  assert.equal(value.files.length, 1);
  const file = JSON.parse(fs.readFileSync(path.join(h.root, 'search-dir-result.json'), 'utf8'));
  assert.equal(file.complete, false);
  assert.equal(file.matched, 1);
});

test('CLI share-dir 传递确认参数，未通过时退出 8，JSON 与普通日志不泄露链接和提取码', async (t) => {
  const h = harness(t);
  let received = null;
  h.service.shareDir = async (_page, _dir, opts) => {
    received = opts;
    if (!opts.yes) {
      return {
        ok: false, status: 'need-confirm', reason: 'need-confirm', planId: 'plan-1',
        expiresAt: 999, scope: ['remote-dir', '/docs'], targets: [{ fsid: '1', name: 'alpha.txt' }],
        planned: 1, scanComplete: true, submitted: false,
      };
    }
    return {
      ok: false, status: 'partial', created: 1, verified: 0, planned: 1, total: 1, failed: 0, unknown: 1,
      link: 'https://pan.baidu.com/s/FAKEONLY', shortUrl: 'https://pan.baidu.com/s/FAKEONLY', pwd: 'Z9xQ',
      possibleLink: 'https://pan.baidu.com/s/FAKEONLY', possiblePwd: 'Z9xQ', qrcodeurl: 'https://pan.baidu.com/s/FAKEONLY?pwd=Z9xQ',
      attempts: [{ name: 'alpha.txt', status: 'unverified', link: 'https://pan.baidu.com/s/FAKEONLY', pwd: 'Z9xQ' }],
    };
  };
  const first = await runCli(['share-dir', '/docs', '--period=7', '--json'], h.deps);
  assert.equal(first.exitCode, 9);
  const plan = JSON.parse(h.out.at(-1));
  assert.equal(plan.status, 'need-confirm');
  assert.equal(plan.planId, 'plan-1');
  assert.deepEqual(plan.targets, [{ fsid: '1', name: 'alpha.txt' }]);
  assert.equal(h.launched, 1);

  const second = await runCli(['share-dir', '/docs', '--period=7', '--pwd=Ab12', '--yes', '--plan=plan-1', '--json'], h.deps);
  assert.equal(second.exitCode, 8);
  assert.equal(received.period, '7');
  assert.equal(received.pwd, 'Ab12');
  assert.equal(received.yes, true);
  assert.equal(received.planId, 'plan-1');
  const text = h.out.slice(-1)[0];
  assert.equal(JSON.parse(text).status, 'partial');
  assert.equal(JSON.parse(text).created, 1);
  assert.equal(JSON.parse(text).verified, 0);
  assert.doesNotMatch(text, /FAKEONLY|Z9xQ|pan\.baidu\.com\/s\//);
  assert.equal(h.out.length, 2);

  const human = harness(t);
  human.service.shareFile = async () => ({
    ok: true, status: 'verified', verified: true, created: true, name: 'alpha.txt',
    link: 'https://pan.baidu.com/s/FAKEONLY', pwd: 'Z9xQ', listFile: path.join(human.root, 'share-list.json'),
  });
  const humanRun = await runCli(['share', 'alpha.txt'], human.deps);
  assert.equal(humanRun.exitCode, 0);
  assert.doesNotMatch(human.out.join('\n'), /FAKEONLY|Z9xQ|pan\.baidu\.com\/s\//);
  assert.match(human.out.join('\n'), /share-list\.json/);
});

test('CLI share-cancel 仅 Yes+计划可用；脱敏 JSON，显式单条也需确认', async (t) => {
  const h = harness(t);
  let got = null;
  h.service.cancelShares = async (_page, ids, opts) => {
    got = { ids, opts };
    if (!opts.yes) return { ok: false, status: 'need-confirm', planId: 'c1', planned: 1, targets: [{ shareId: '12', path: '/a.txt', state: 'expired' }], expiresAt: 100, scope: ['share-ids', '12'] };
    return { ok: true, status: 'verified', cancelled: 1, removed: ['12'], linkDead: true, listVerified: true, link: 'https://pan.baidu.com/s/FAKEONLY', pwd: 'Z9xQ' };
  };
  const first = await runCli(['share-cancel', '12', '--json'], h.deps);
  assert.equal(first.exitCode, 9);
  assert.equal(got.ids[0], '12');
  assert.equal(JSON.parse(h.out[0]).planId, 'c1');
  const second = await runCli(['share-cancel', '12', '--yes', '--plan=c1', '--json'], h.deps);
  assert.equal(second.exitCode, 0);
  assert.equal(got.opts.yes, true);
  assert.equal(got.opts.planId, 'c1');
  const value = JSON.parse(h.out[1]);
  assert.equal(value.status, 'verified');
  assert.equal(value.cancelled, 1);
  assert.doesNotMatch(h.out[1], /FAKEONLY|Z9xQ|pan\.baidu\.com\/s\//);
});

test('CLI download-dir 保留默认不递归，并把并发与跳过选项接到服务', async (t) => {
  const h = harness(t);
  const seen = [];
  h.service.downloadDir = async (_ctx, _page, _remote, _dest, opts) => {
    seen.push(opts);
    return { ok: false, status: 'scan-incomplete', scanComplete: false, total: 0, done: 0, skipped: 0, failed: 0 };
  };
  const r = await runCli(['download-dir', '/docs', path.join(h.root, 'out'), '--concurrency=2', '--skip-existing', '--json'], h.deps);
  assert.equal(r.exitCode, 6);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].recursive, false);
  assert.equal(seen[0].skipExisting, true);
  assert.equal(seen[0].concurrency, 2);
});

test('CLI 目标参数 --remote-path 与 --fs-id 一起交给实际解析，不用关键词重搜', async (t) => {
  const h = harness(t);
  let seen = null;
  h.service.resolveTarget = async (_page, spec) => {
    seen = spec;
    return { ok: true, meta: { name: 'alpha.txt', path: '/docs/alpha.txt', fs_id: '7', size: 2, isdir: false } };
  };
  const r = await runCli(['resolve', '--remote-path=/docs/alpha.txt', '--fs-id=7', '--json'], h.deps);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(seen, { remotePath: '/docs/alpha.txt', fsId: '7' });
  assert.equal(JSON.parse(h.out[0]).target.fsId, '7');
});

test('第六轮 CLI upload-dir 对尚不存在的根目录创建、重新列举并上传后退出 0', async (t) => {
  const h = harness(t);
  const localDir = path.join(h.root, 'incoming');
  fs.mkdirSync(localDir, { recursive: true });
  fs.writeFileSync(path.join(localDir, 'new.txt'), 'hello', 'utf8');
  let exists = false;
  let creates = 0;
  let currentDir = null;
  const entries = [];
  h.service.apiListAll = async (_page, dir) => {
    if (dir === '/fresh-root' && !exists) {
      return { errno: -9, complete: false, reason: 'api-error', files: [], list: [] };
    }
    const files = dir === '/fresh-root'
      ? entries.map((e) => ({ ...e, path: '/fresh-root/' + e.name }))
      : [];
    const listing = { errno: 0, complete: true, reason: 'short-page', count: files.length, list: files, files };
    if (dir !== '/fresh-root' && !exists) return { errno: -9, complete: false, reason: 'api-error', files: [], list: [] };
    return listing;
  };
  h.service.ensureRemoteDir = async (_page, dir) => {
    if (dir === '/fresh-root' && !exists) { exists = true; creates += 1; }
    return { ok: true, path: dir };
  };
  h.service.gotoRemoteDir = async (_page, dir) => {
    currentDir = dir;
    return { ok: true, target: dir, path: dir, ready: true, rows: entries.length };
  };
  h.service.readUiState = async () => ({
    ready: true, categoryReady: true, directoryReady: true, uploadReady: true,
    path: currentDir, names: entries.map((e) => e.name),
  });
  h.service.findUploadInput = async () => ({
    setInputFiles: async (file) => {
      entries.push({ fs_id: '901', name: path.basename(file), size: fs.statSync(file).size, isdir: false });
    },
  });
  const r = await runCli(['upload-dir', localDir, '/fresh-root', '--json'], h.deps);
  assert.equal(r.exitCode, 0);
  assert.equal(creates, 1);
  const value = JSON.parse(h.out.at(-1));
  assert.equal(value.ok, true);
  assert.equal(value.done, 1);
  assert.equal(entries.length, 1);
});
