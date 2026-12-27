'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempRoot } = require('./support/fakes.cjs');
const { response, unreadableResponse, fakeBrowser, goodScript } = require('./support/share-fake.cjs');

const SHARE = 'https://pan.baidu.com/s/1SyntheticOnly';

async function load() {
  return require('../scripts/share-check.cjs');
}

test('匿名检查 CLI 只调用共享验证器，默认不出截图且日志不泄码或链接', async (t) => {
  const { runShareCheck } = await load();
  const out = [];
  const err = [];
  let closed = 0;
  let received = null;
  const r = await runShareCheck([SHARE, 'AB12', '--json'], {
    stdout: (x) => out.push(String(x)), stderr: (x) => err.push(String(x)),
    launchBrowser: async () => ({ close: async () => { closed += 1; } }),
    probeShareIn: async (browser, href, code, opts) => {
      received = { href, code, opts };
      return { kind: 'verified', listOk: true, verifyErrno: 0, targetMatched: true, title: '报告.pdf' };
    },
  });
  assert.equal(r.exitCode, 0);
  assert.equal(closed, 1);
  assert.equal(received.opts.screenshot, false);
  const value = JSON.parse(out.at(-1));
  assert.equal(value.kind, 'verified');
  assert.equal(out.join('\n').includes(SHARE), false);
  assert.equal(out.join('\n').includes('AB12'), false);
  assert.equal(err.join('\n').includes(SHARE), false);
});

test('匿名检查 CLI 在启动前拒绝非可信地址；按需截图并绑定任务名', async (t) => {
  const { runShareCheck } = await load();
  let launched = 0;
  const invalid = await runShareCheck(['https://evil.example/s/x', 'AB12'], {
    launchBrowser: async () => { launched += 1; return {}; }, probeShareIn: async () => { throw new Error('must not probe'); },
    stdout: () => {}, stderr: () => {},
  });
  assert.equal(invalid.exitCode, 2);
  assert.equal(launched, 0);
  const shots = tempRoot(t);
  let received = null;
  const ok = await runShareCheck([SHARE, 'AB12', '--screenshot', '--shots-dir=' + shots, '--task-id=job1', '--timeout=1000'], {
    launchBrowser: async () => ({ close: async () => {} }),
    probeShareIn: async (_browser, _href, _code, opts) => { received = opts; return { kind: 'verified', verifyErrno: 0 }; },
    stdout: () => {}, stderr: () => {},
  });
  assert.equal(ok.exitCode, 0);
  assert.equal(received.screenshot, true);
  assert.equal(received.taskId, 'job1');
  assert.equal(received.shotsDir, shots);
  assert.equal(received.timeoutMs, 1000);
  assert.equal(fs.existsSync(shots), true);
});

test('第六轮 share-check CLI 未提供目标名时，有效链接+正确码凭充分正证退出 0 verified', async () => {
  const { runShareCheck } = await load();
  const out = [];
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page }) {
      page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
      page.emit('response', response('https://pan.baidu.com/share/list?surl=x', {
        errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }],
      }));
      page.state.text = '分享的文件：报告.pdf';
      page.state.codeInputs = 0;
    },
  };
  const r = await runShareCheck([SHARE, 'AB12', '--json', '--timeout=300'], {
    launchBrowser: async () => fakeBrowser(script),
    stdout: (line) => out.push(String(line)), stderr: () => {},
  });
  assert.equal(r.exitCode, 0);
  const value = JSON.parse(out.at(-1));
  assert.equal(value.kind, 'verified');
  assert.equal(value.listOk, true);
});

test('第六轮 share-check CLI 错码即使 verify 正文不可读也退出 4 rejected', async () => {
  const { runShareCheck } = await load();
  const out = [];
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page }) {
      page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
      page.state.text = '提取码错误，请重新输入';
    },
  };
  const r = await runShareCheck([SHARE, 'ZZ99', '--json', '--timeout=300'], {
    launchBrowser: async () => fakeBrowser(script),
    stdout: (line) => out.push(String(line)), stderr: () => {},
  });
  assert.equal(r.exitCode, 4);
  assert.equal(JSON.parse(out.at(-1)).kind, 'rejected');
});

test('第六轮 share-check CLI 失效链接退出 4、缺码退出 4、超时退出 6', async () => {
  const { runShareCheck } = await load();
  const launch = (script) => async () => fakeBrowser(script);
  const dead = await runShareCheck([SHARE, 'AB12', '--json', '--timeout=300'], {
    launchBrowser: launch({ goto({ page }) { page.state = { href: page.url, text: '分享的文件已经被取消', codeInputs: 0, captcha: false }; } }),
    stdout: () => {}, stderr: () => {},
  });
  assert.equal(dead.exitCode, 4);
  assert.equal(dead.result.kind, 'dead');
  const needs = await runShareCheck([SHARE, '--json', '--timeout=300'], {
    launchBrowser: launch(goodScript()), stdout: () => {}, stderr: () => {},
  });
  assert.equal(needs.exitCode, 4);
  assert.equal(needs.result.kind, 'needs-code');
  const timeout = await runShareCheck([SHARE, 'AB12', '--json', '--timeout=100'], {
    launchBrowser: launch({ goto({ page }) { page.state = { href: page.url, text: '请输入提取码', codeInputs: 1, captcha: false }; }, submit() {} }),
    stdout: () => {}, stderr: () => {},
  });
  assert.equal(timeout.exitCode, 6);
  assert.equal(timeout.result.kind, 'unverified');
});
