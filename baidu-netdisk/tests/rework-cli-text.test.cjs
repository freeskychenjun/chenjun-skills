'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanService } = require('../scripts/lib/pan-service.cjs');
const { runCli } = require('../scripts/pan.cjs');

function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'baidu-pan-cli-text-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = createPanService({
    root,
    profileDir: path.join(root, 'profile'),
    shotsDir: path.join(root, 'shots'),
  });
  service.log = () => {};
  service.checkSession = async () => ({ ok: true, status: 'authenticated', authenticated: true, empty: false });
  const page = { goto: async () => null };
  const context = { pages: () => [page], close: async () => {} };
  const out = [];
  const err = [];
  return {
    service, out, err,
    deps: {
      createService: () => service,
      launchBrowser: async () => context,
      stdout: (line) => out.push(String(line)),
      stderr: (line) => err.push(String(line)),
    },
  };
}

const SHARE_PREVIEW = {
  ok: false, status: 'need-confirm', reason: 'need-confirm', planId: 'review-share-1',
  expiresAt: 1700003600000, scope: ['remote-dir', '/资料/报告', 'direct'],
  remoteDir: '/资料/报告', period: '7', recursive: false, planned: 2, total: 2, submitted: false,
  targets: [
    { fsid: '101', name: '年度报告.pdf', path: '/资料/报告/年度报告.pdf', size: 2048 },
    { fsid: '202', name: '附图.png', path: '/资料/报告/附图.png', size: null },
  ],
  // 即使预览结果带上了敏感字段，非 JSON 渲染也只能挑选已脱敏的核对字段。
  link: 'https://pan.baidu.com/s/DO-NOT-LEAK', pwd: 'Zz99', possibleLink: 'https://pan.baidu.com/s/DO-NOT-LEAK2',
};

const CANCEL_PREVIEW = {
  ok: false, status: 'need-confirm', reason: 'need-confirm', planId: 'review-cancel-1',
  expiresAt: 1700003600000, scope: ['share-ids', '42', '88'], mode: 'ids', planned: 2, submitted: false,
  targets: [
    { shareId: '42', path: '/资料/报告/年度报告.pdf', state: 'active', daysLeft: 3 },
    { shareId: '88', path: '/资料/归档.zip', state: 'expired', daysLeft: -2 },
  ],
  link: 'https://pan.baidu.com/s/DO-NOT-LEAK', pwd: 'Zz99',
};

function assertNoSecrets(text) {
  assert.doesNotMatch(text, /DO-NOT-LEAK|pan\.baidu\.com\/s\//);
  assert.doesNotMatch(text, /Zz99/);
}

test('第二轮 resolve 歧义的非 JSON 输出给出脱敏候选路径、ID、大小并提示未执行写入', async (t) => {
  const h = harness(t);
  h.service.resolveTarget = async () => ({
    ok: false, reason: 'ambiguous',
    candidates: [
      { fs_id: '101', name: '同名文件.txt', path: '/资料/一组/同名文件.txt', size: 12 },
      { fs_id: '202', name: '同名文件.txt', path: '/资料/二组/同名文件.txt', size: 34 },
    ],
    link: 'https://pan.baidu.com/s/DO-NOT-LEAK', pwd: 'Zz99',
  });
  const r = await runCli(['resolve', '同名文件'], h.deps);
  assert.equal(r.exitCode, 5);
  const text = h.out.join('\n');
  assert.match(text, /未唯一确认|歧义/);
  assert.match(text, /\/资料\/一组\/同名文件\.txt/);
  assert.match(text, /\/资料\/二组\/同名文件\.txt/);
  assert.match(text, /101/);
  assert.match(text, /202/);
  assert.match(text, /12\s*字节/);
  assert.match(text, /34\s*字节/);
  assert.match(text, /未执行|未写入|没有执行/);
  assertNoSecrets(text);
});

test('第二轮 share-dir 非 JSON 预览显示目标、范围、期限、后果、计划 ID 且不说已尝试', async (t) => {
  const h = harness(t);
  h.service.shareDir = async () => ({ ...SHARE_PREVIEW });
  const r = await runCli(['share-dir', '/资料/报告', '--period=7'], h.deps);
  assert.equal(r.exitCode, 9);
  const text = h.out.join('\n');
  assert.match(text, /计划 ID:\s*review-share-1/);
  assert.match(text, /\/资料\/报告/);
  assert.match(text, /直接子项|不递归/);
  assert.match(text, /分享期限[^\n]*7\s*天/);
  assert.ok(text.includes(new Date(SHARE_PREVIEW.expiresAt).toISOString()));
  assert.match(text, /年度报告\.pdf/);
  assert.match(text, /附图\.png/);
  assert.match(text, /\/资料\/报告\/年度报告\.pdf/);
  assert.match(text, /\/资料\/报告\/附图\.png/);
  assert.match(text, /101/);
  assert.match(text, /202/);
  assert.match(text, /2048\s*字节/);
  assert.match(text, /后果[^\n]*提交[^\n]*分享/);
  assert.match(text, /--yes --plan=review-share-1/);
  assert.match(text, /未提交|未执行|尚未/);
  assert.doesNotMatch(text, /已尝试/);
  assertNoSecrets(text);
});

test('第二轮 share-dir 过期或变更后重发预览时仍按 need-confirm 展示新范围，未执行旧确认', async (t) => {
  const h = harness(t);
  h.service.shareDir = async () => ({
    ...SHARE_PREVIEW, reason: 'plan-stale', planId: 'review-share-new-2',
    remoteDir: '/资料/报告/新增', targets: [{ fsid: '303', name: '新增.txt', path: '/资料/报告/新增/新增.txt', size: 9 }],
    planned: 1, total: 1, scope: ['remote-dir', '/资料/报告/新增', 'direct'],
  });
  const r = await runCli(['share-dir', '/资料/报告/新增', '--period=7', '--yes', '--plan=review-share-old'], h.deps);
  assert.equal(r.exitCode, 9);
  const text = h.out.join('\n');
  assert.match(text, /计划 ID:\s*review-share-new-2/);
  assert.match(text, /\/资料\/报告\/新增\/新增\.txt/);
  assert.match(text, /303/);
  assert.match(text, /过期|变化|重新预览/);
  assert.match(text, /--yes --plan=review-share-new-2/);
  assert.match(text, /未提交|未执行|尚未/);
  assert.doesNotMatch(text, /已尝试/);
  assert.equal(text.includes('review-share-old'), false);
  assertNoSecrets(text);
});

test('第二轮 share-cancel 非 JSON 预览展示目标、条件范围、计划时效和不可恢复后果', async (t) => {
  const h = harness(t);
  h.service.cancelShares = async () => ({ ...CANCEL_PREVIEW });
  const r = await runCli(['share-cancel', '42', '88'], h.deps);
  assert.equal(r.exitCode, 9);
  const text = h.out.join('\n');
  assert.match(text, /计划 ID:\s*review-cancel-1/);
  assert.match(text, /范围[^\n]*42/);
  assert.match(text, /范围[^\n]*88/);
  assert.match(text, /年度报告\.pdf/);
  assert.match(text, /归档\.zip/);
  assert.match(text, /分享 ID:\s*42/);
  assert.match(text, /分享 ID:\s*88/);
  assert.match(text, /有效|过期/);
  assert.ok(text.includes(new Date(CANCEL_PREVIEW.expiresAt).toISOString()));
  assert.match(text, /后果[^\n]*撤销/);
  assert.match(text, /失效|不可恢复/);
  assert.match(text, /--yes --plan=review-cancel-1/);
  assert.match(text, /未提交|未执行|尚未/);
  assert.doesNotMatch(text, /已尝试/);
  assertNoSecrets(text);
});

test('第二轮 share-cancel 过期或变更后的新预览不说已尝试，条件范围也完整可核对', async (t) => {
  const h = harness(t);
  h.service.cancelShares = async () => ({
    ...CANCEL_PREVIEW, reason: 'plan-expired', planId: 'review-cancel-new-2',
    scope: ['condition:expired'], mode: 'expired',
    targets: [{ shareId: '91', path: '/资料/旧报告.docx', state: 'expired', daysLeft: -1 }], planned: 1,
  });
  const r = await runCli(['share-cancel', '--expired', '--yes', '--plan=review-cancel-old'], h.deps);
  assert.equal(r.exitCode, 9);
  const text = h.out.join('\n');
  assert.match(text, /计划 ID:\s*review-cancel-new-2/);
  assert.match(text, /已过期|源失效/);
  assert.match(text, /旧报告\.docx/);
  assert.match(text, /91/);
  assert.match(text, /过期|重新预览/);
  assert.match(text, /--yes --plan=review-cancel-new-2/);
  assert.match(text, /未提交|未执行|尚未/);
  assert.doesNotMatch(text, /已尝试/);
  assert.equal(text.includes('review-cancel-old'), false);
  assertNoSecrets(text);
});
