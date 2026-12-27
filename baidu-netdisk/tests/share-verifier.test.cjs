'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { response, unreadableResponse, fakeBrowser, goodScript, opts } = require('./support/share-fake.cjs');

function load() {
  return require('../scripts/lib/share-verify.cjs');
}

const SHARE = 'https://pan.baidu.com/s/1SyntheticOnly';

test('匿名验证器：可信分享页成功响应+目标名称为正证，换错码明确拒绝为反证', async () => {
  const { probeShareIn } = load();
  const browser = fakeBrowser(goodScript());
  const positive = await probeShareIn(browser, SHARE, 'AB12', opts({ wantName: '报告.pdf' }));
  assert.equal(positive.kind, 'verified');
  assert.equal(positive.listOk, true);
  assert.equal(positive.verifyErrno, 0);
  assert.equal(browser.active, 0);
  const negative = await probeShareIn(browser, SHARE, 'ZZ99', opts());
  assert.equal(negative.kind, 'rejected');
  assert.equal(negative.verifyErrno, -12);
  assert.equal(browser.active, 0);
});

test('匿名验证器：错误提取码不得产出 positive，目标名不符也不得通过', async () => {
  const { probeShareIn } = load();
  const wrong = await probeShareIn(fakeBrowser(goodScript()), SHARE, 'ZZ99', opts());
  assert.equal(wrong.kind, 'rejected');
  const mismatch = await probeShareIn(fakeBrowser(goodScript()), SHARE, 'AB12', opts({ wantName: '别的.pdf' }));
  assert.equal(mismatch.kind, 'unverified');
  assert.equal(mismatch.reason, 'target-mismatch');
});

test('匿名验证器：已取消页明确 dead；普通输入页不填码且超时 unknown', async () => {
  const { probeShareIn } = load();
  const deadBrowser = fakeBrowser({ goto({ page }) { page.state = { href: page.url, text: '分享的文件已经被取消', codeInputs: 0, captcha: false }; } });
  const dead = await probeShareIn(deadBrowser, SHARE, 'AB12', opts());
  assert.equal(dead.kind, 'dead');
  const generic = fakeBrowser({ goto({ page }) { page.state = { href: page.url, text: '请输入内容', codeInputs: 0, captcha: false }; } });
  const unknown = await probeShareIn(generic, SHARE, 'AB12', opts());
  assert.equal(unknown.kind, 'unverified');
  assert.equal(unknown.reason, 'timeout');
  assert.equal(generic.sink.contextsClosed, 1);
  assert.equal(generic.sink.contexts, 1);
});

test('匿名验证器：非 pan.baidu.com 重定向在填码前阻断', async () => {
  const { probeShareIn } = load();
  const browser = fakeBrowser(goodScript({ goto({ page }) { page.state = { href: 'https://evil.example/share', text: '请输入提取码', codeInputs: 1, captcha: false }; } }));
  const r = await probeShareIn(browser, SHARE, 'AB12', opts());
  assert.equal(r.kind, 'blocked');
  assert.equal(r.reason, 'untrusted-page');
  assert.equal(browser.active, 0);
  assert.equal(browser.maxActive, 1);
});

test('匿名验证器：验证码、无响应、验证成功但无清单都不算正证', async () => {
  const { probeShareIn } = load();
  const captcha = fakeBrowser({ goto({ page }) { page.state = { href: page.url, text: '请完成安全验证', codeInputs: 1, captcha: true }; } });
  assert.equal((await probeShareIn(captcha, SHARE, 'AB12', opts())).kind, 'unverified');
  const silent = fakeBrowser({ goto({ page }) { page.state = { href: page.url, text: '请输入提取码', codeInputs: 1, captcha: false }; }, submit() {} });
  assert.equal((await probeShareIn(silent, SHARE, 'AB12', opts())).reason, 'timeout');
  const noList = fakeBrowser({ goto: goodScript().goto, submit({ page }) { page.emit('response', response('https://pan.baidu.com/share/verify?surl=x', { errno: 0 })); } });
  assert.equal((await probeShareIn(noList, SHARE, 'AB12', opts())).kind, 'unverified');
});

test('匿名验证器：拒绝百度域外地址与不支持的路径，恶意目标名不进入截图文件名', async () => {
  const { validateShareUrl, safeScreenshotName, probeShareIn } = load();
  assert.equal(validateShareUrl('https://evil.example/s/x').ok, false);
  assert.equal(validateShareUrl('http://pan.baidu.com/s/x').ok, false);
  assert.equal(validateShareUrl('https://pan.baidu.com/disk/home').ok, false);
  assert.equal(validateShareUrl(SHARE + '?pwd=1234').ok, true);
  assert.equal(safeScreenshotName('../../链接?x=1'), 'share-probe-unknown.png');
  let browserCalls = 0;
  const never = { async newContext() { browserCalls++; } };
  const r = await probeShareIn(never, 'https://evil.example/s/x', 'AB12', opts());
  assert.equal(r.kind, 'blocked');
  assert.equal(browserCalls, 0);
});

test('第六轮：verify 响应正文不可读但 list 成功且页面显示目标，仍可判 verified', async () => {
  const { probeShareIn } = load();
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page, value }) {
      if (value === 'AB12') {
        page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
        page.emit('response', response('https://pan.baidu.com/share/list?surl=x', {
          errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }],
        }));
        page.state.text = '分享的文件：报告.pdf';
        page.state.codeInputs = 0;
      } else {
        page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
        page.state.text = '提取码错误，请重新输入';
      }
    },
  };
  const withTarget = await probeShareIn(fakeBrowser(script), SHARE, 'AB12', opts({ wantName: '报告.pdf' }));
  assert.equal(withTarget.kind, 'verified');
  assert.equal(withTarget.listOk, true);
  assert.equal(withTarget.verifyErrno, null);
  assert.equal(withTarget.targetMatched, true);

  const withoutTarget = await probeShareIn(fakeBrowser(script), SHARE, 'AB12', opts());
  assert.equal(withoutTarget.kind, 'verified', '独立 share-check 无需目标名也能凭充分正证通过');
});

test('第六轮：verify 正文不可读且 list 失败仍为未知，不判通过', async () => {
  const { probeShareIn } = load();
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page }) {
      page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
      page.emit('response', response('https://pan.baidu.com/share/list?surl=x', { errno: -1 }));
      page.state.text = '分享的文件：报告.pdf';
      page.state.codeInputs = 0;
    },
  };
  const result = await probeShareIn(fakeBrowser(script), SHARE, 'AB12', opts({ wantName: '报告.pdf' }));
  assert.equal(result.kind, 'unverified');
  assert.notEqual(result.kind, 'verified');
});

test('第六轮：错码也能进入分享页时反证失败，创建后复核不得判 verified', async t => {
  const { api } = require('./support/fakes.cjs').makeService(t);
  const { fakeBrowser: browserFake, response: resp, unreadableResponse: unread } = require('./support/share-fake.cjs');
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page }) {
      page.emit('response', unread('https://pan.baidu.com/share/verify?surl=x'));
      page.emit('response', resp('https://pan.baidu.com/share/list?surl=x', {
        errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }],
      }));
      page.state.text = '分享的文件：报告.pdf';
      page.state.codeInputs = 0;
    },
  };
  const result = await api.verifyItemsWithBrowser(browserFake(script), [
    { attemptId: 'a1', created: true, name: '报告.pdf', link: SHARE, pwd: 'AB12' },
  ]);
  assert.equal(result.negOk, false, '错码也能进入时必须识别验证器失效');
  assert.equal(result.items[0].verified, false);
  assert.equal(result.items[0].status, 'unverified');
  assert.equal(result.items[0].reason, 'negative-control-failed');
});

test('第六轮：分享内容页的登录框含“请输入手机号/请输入验证码”不触发 captcha', async () => {
  const { probeShareIn, LOGIN_MODAL_RE } = load();
  assert.equal(LOGIN_MODAL_RE.test('请输入手机号 请输入验证码 登录'), true);
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page }) {
      page.emit('response', response('https://pan.baidu.com/share/verify?surl=x', { errno: 0 }));
      page.emit('response', response('https://pan.baidu.com/share/list?surl=x', {
        errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }],
      }));
      page.state.text = '分享的文件：报告.pdf\n请输入手机号\n请输入验证码\n登录';
      page.state.codeInputs = 0;
    },
  };
  const result = await probeShareIn(fakeBrowser(script), SHARE, 'AB12', opts({ wantName: '报告.pdf' }));
  assert.equal(result.kind, 'verified');
  assert.notEqual(result.reason, 'captcha');
});

test('第六轮：生产 verifyItemsWithBrowser 在 verify 正文缺失、正证充分时 verified 且反证仍通过', async t => {
  const { api } = require('./support/fakes.cjs').makeService(t);
  const script = {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
    },
    submit({ page, value }) {
      if (value === 'AB12') {
        page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
        page.emit('response', response('https://pan.baidu.com/share/list?surl=x', {
          errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }],
        }));
        page.state.text = '分享的文件：报告.pdf';
        page.state.codeInputs = 0;
      } else {
        page.emit('response', unreadableResponse('https://pan.baidu.com/share/verify?surl=x'));
        page.state.text = '提取码错误，请重新输入';
      }
    },
  };
  const result = await api.verifyItemsWithBrowser(fakeBrowser(script), [
    { attemptId: 'a1', created: true, name: '报告.pdf', link: SHARE, pwd: 'AB12' },
  ]);
  assert.equal(result.negOk, true);
  assert.equal(result.items[0].verified, true);
  assert.equal(result.items[0].status, 'verified');
  assert.equal(result.items[0].positiveKind, 'verified');
});
