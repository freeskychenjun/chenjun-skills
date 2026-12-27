'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeService, readJson } = require('./support/fakes.cjs');

const NOW_SEC = 1700000000;
const DAY = 86400;

function rec(id, extra = {}) {
  return {
    shareid: id, shareId: id, status: 0, expiredType: 0,
    lastExpireTime: NOW_SEC + 3 * DAY, typicalPath: '/files/' + id + '.txt',
    shortlink: 'https://pan.baidu.com/s/SECRET' + id, passwd: 'PW' + id,
    ...extra,
  };
}

function sampleRecords() {
  const expired = rec('e1', { lastExpireTime: NOW_SEC - DAY });
  const dead = rec('d1', { status: 1 });
  const active = rec('a1', { lastExpireTime: NOW_SEC + 3 * DAY });
  const active30 = rec('a30', { lastExpireTime: NOW_SEC + 30 * DAY });
  const forever = rec('f1', { lastExpireTime: 0 });
  const noStatus = rec('ms'); delete noStatus.status;
  const noType = rec('mt'); delete noType.expiredType;
  const noExpire = rec('me'); delete noExpire.lastExpireTime;
  const noPath = rec('mp'); delete noPath.typicalPath;
  return { expired, dead, active, active30, forever, noStatus, noType, noExpire, noPath };
}

function fakeCancel(api, initial, ctl = {}) {
  ctl.records = initial.map((x) => ({ ...x }));
  ctl.posts = 0;
  ctl.posted = [];
  ctl.fetchCalls = 0;
  ctl.checks = 0;
  ctl.remove = ctl.remove !== false;
  ctl.linkDead = ctl.linkDead !== false;
  ctl.responseErrno = 0;
  api.fetchShares = async () => {
    ctl.fetchCalls += 1;
    if (ctl.failFetchAt === ctl.fetchCalls) {
      return { errno: 0, complete: false, reason: 'capped', list: [], count: 0, pages: 1 };
    }
    return { errno: 0, complete: true, list: ctl.records.map((x) => ({ ...x })), count: ctl.records.length, pages: 1, serverTime: 1700000000000 };
  };
  api.getToken = async () => 'fake-token';
  api.cancelShareIds = async (_page, ids) => {
    ctl.posts += 1;
    ctl.posted.push(ids.slice());
    if (ctl.responseErrno === 0 && ctl.remove) {
      const drop = new Set(ids);
      ctl.records = ctl.records.filter((x) => !drop.has(String(x.shareid)));
    }
    return { httpStatus: 200, text: JSON.stringify({ errno: ctl.responseErrno }) };
  };
  api.checkShareDead = async () => { ctl.checks += 1; return { dead: ctl.linkDead, kind: ctl.linkDead ? 'dead' : 'verified', reason: ctl.linkDead ? null : 'still-active' }; };
  return ctl;
}

test('R6 expState 明确区分过期、源失效、永久、有效，缺字段不猜', async (t) => {
  const { api } = makeService(t);
  const r = sampleRecords();
  const kind = (x) => api.expState(x).kind;
  assert.equal(kind(r.expired), 'expired');
  assert.equal(kind(r.dead), 'dead');
  assert.equal(kind(r.active), 'active');
  assert.ok(api.expState(r.active).daysLeft >= 2);
  assert.equal(kind(r.forever), 'forever');
  for (const key of ['noStatus', 'noType', 'noExpire', 'noPath']) {
    assert.equal(kind(r[key]), 'unknown', key);
    assert.ok(api.expState(r[key]).reason, key);
  }
});

test('R6 shares --invalid/--expiring 只输出可证实状态，日志与 shares.json 不含链接或提取码', async (t) => {
  const { api, root, logs } = makeService(t);
  const r = sampleRecords();
  const all = [r.expired, r.dead, r.active, r.active30, r.forever, r.noStatus, r.noType, r.noExpire, r.noPath];
  fakeCancel(api, all);
  const invalid = await api.listShares(null, { invalid: true });
  assert.equal(invalid.ok, true);
  assert.deepEqual(invalid.items.map((x) => x.shareId).sort(), ['d1', 'e1']);
  const expiring = await api.listShares(null, { expiring: 7 });
  assert.deepEqual(expiring.items.map((x) => x.shareId), ['a1']);
  const sentinel = JSON.stringify({ invalid: invalid.items, expiring: expiring.items }) + logs.join('\n');
  assert.equal(sentinel.includes('SECRET'), false);
  assert.equal(sentinel.includes('PW'), false);
  const saved = fs.readFileSync(path.join(root, 'shares.json'), 'utf8');
  assert.equal(saved.includes('SECRET'), false);
  assert.equal(saved.includes('PW'), false);
});

test('R6 条件撤销绑定已预览集合/时效，一张确认只能执行一次且核验通过才算成功', async (t) => {
  const { api } = makeService(t);
  const r = sampleRecords();
  const all = [r.expired, r.dead, r.active, r.active30, r.forever, r.noStatus, r.noType, r.noExpire, r.noPath];
  const ctl = fakeCancel(api, all);
  const preview = await api.cancelShares(null, null, { expired: true });
  assert.equal(preview.status, 'need-confirm');
  assert.equal(preview.planned, 2);
  assert.deepEqual(preview.targets.map((x) => x.shareId).sort(), ['d1', 'e1']);
  assert.equal(preview.targets.some((x) => /shortlink|passwd|link/.test(JSON.stringify(x))), false);
  assert.equal(ctl.posts, 0);
  const run = await api.cancelShares(null, null, { expired: true, yes: true, planId: preview.planId });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'verified');
  assert.equal(run.cancelled, 2);
  assert.equal(run.listVerified, true);
  assert.equal(run.linkDead, true);
  assert.equal(ctl.posts, 1);
  assert.deepEqual(ctl.posted[0].slice().sort(), ['d1', 'e1']);
  assert.deepEqual(ctl.records.map((x) => x.shareid).sort(), ['a1', 'a30', 'f1', 'me', 'mp', 'ms', 'mt']);
  const preview2 = readJson(path.join(api.root, 'share-cancel.json'));
  assert.equal(preview2.targets.length, 2);
  assert.equal(fs.readFileSync(path.join(api.root, 'share-cancel.json'), 'utf8').includes('SECRET'), false);
  const replay = await api.cancelShares(null, null, { expired: true, yes: true, planId: preview.planId });
  assert.equal(replay.ok, false);
  assert.equal(ctl.posts, 1, '同 plan 重放不得再次撤销');
});

test('R6 单条预览后目标变化或确认过期均不执行，重新预览确认后才执行', async (t) => {
  const { api, clock } = makeService(t);
  const target = rec('s1', { lastExpireTime: 0 });
  const ctl = fakeCancel(api, [target]);
  const preview = await api.cancelShares(null, ['s1']);
  assert.equal(preview.status, 'need-confirm');
  assert.equal(preview.planned, 1);
  assert.equal(ctl.posts, 0);
  ctl.records[0].typicalPath = '/files/s1-moved.txt';
  const stale = await api.cancelShares(null, ['s1'], { yes: true, planId: preview.planId });
  assert.equal(stale.status, 'need-confirm');
  assert.equal(stale.reason, 'plan-stale');
  assert.notEqual(stale.planId, preview.planId);
  assert.equal(ctl.posts, 0);
  clock.advance(60001);
  const expired = await api.cancelShares(null, ['s1'], { yes: true, planId: stale.planId });
  assert.equal(expired.status, 'need-confirm');
  assert.equal(expired.reason, 'plan-expired');
  assert.equal(ctl.posts, 0);
  const run = await api.cancelShares(null, ['s1'], { yes: true, planId: expired.planId });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'verified');
  assert.equal(ctl.posts, 1);
  const replay = await api.cancelShares(null, ['s1'], { yes: true, planId: expired.planId });
  assert.equal(replay.ok, false);
  assert.equal(ctl.posts, 1);
});

test('R6 过期条件集合在预览后新增成员，旧确认不得执行', async (t) => {
  const { api } = makeService(t);
  const first = rec('e1', { lastExpireTime: NOW_SEC - DAY });
  const ctl = fakeCancel(api, [first]);
  const preview = await api.cancelShares(null, null, { expired: true });
  const added = rec('e2', { lastExpireTime: NOW_SEC - 2 * DAY });
  ctl.records.push(added);
  const stale = await api.cancelShares(null, null, { expired: true, yes: true, planId: preview.planId });
  assert.equal(stale.status, 'need-confirm');
  assert.equal(stale.reason, 'plan-stale');
  assert.equal(stale.planned, 2);
  assert.equal(ctl.posts, 0);
});

test('R6 撤销后列表不完整只能已提交未核实，不能误报成功', async (t) => {
  const { api } = makeService(t);
  const target = rec('e1', { lastExpireTime: NOW_SEC - DAY });
  const ctl = fakeCancel(api, [target]);
  const preview = await api.cancelShares(null, null, { expired: true });
  ctl.failFetchAt = 3;
  const run = await api.cancelShares(null, null, { expired: true, yes: true, planId: preview.planId });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'submitted-unverified');
  assert.equal(run.reason, 'verification-list-incomplete');
  assert.equal(run.submitted, true);
  assert.equal(run.listVerified, false);
  assert.equal(ctl.posts, 1);
});

test('R6 列表仍存在目标或匿名链接未失效时都不报撤销成功', async (t) => {
  const a = makeService(t);
  const ra = rec('e1', { lastExpireTime: NOW_SEC - DAY });
  const ca = fakeCancel(a.api, [ra], { remove: false });
  const pa = await a.api.cancelShares(null, null, { expired: true });
  const still = await a.api.cancelShares(null, null, { expired: true, yes: true, planId: pa.planId });
  assert.equal(still.ok, false);
  assert.equal(still.status, 'submitted-unverified');
  assert.equal(still.listVerified, true);
  assert.match(still.reason, /still-present/);
  assert.equal(ca.posts, 1);

  const b = makeService(t);
  const rb = rec('e1', { lastExpireTime: NOW_SEC - DAY });
  const cb = fakeCancel(b.api, [rb], { linkDead: false });
  const pb = await b.api.cancelShares(null, null, { expired: true });
  const alive = await b.api.cancelShares(null, null, { expired: true, yes: true, planId: pb.planId });
  assert.equal(alive.ok, false);
  assert.equal(alive.status, 'submitted-unverified');
  assert.equal(alive.listVerified, true);
  assert.equal(alive.linkDead, false);
  assert.match(alive.reason, /link|dead|active/i);
  assert.equal(cb.posts, 1);
});

test('R6 一次确认响应失败且目标仍在时，旧 plan 不可重放，须新预览重新确认', async (t) => {
  const { api } = makeService(t);
  const ctl = fakeCancel(api, [rec('s1', { lastExpireTime: 0 })]);
  const preview = await api.cancelShares(null, ['s1']);
  ctl.responseErrno = -1;
  const first = await api.cancelShares(null, ['s1'], { yes: true, planId: preview.planId });
  assert.notEqual(first.ok, true);
  assert.equal(ctl.posts, 1);
  ctl.responseErrno = 0;
  const replay = await api.cancelShares(null, ['s1'], { yes: true, planId: preview.planId });
  assert.equal(replay.status, 'need-confirm');
  assert.equal(replay.reason, 'plan-used');
  assert.equal(ctl.posts, 1);
  const run = await api.cancelShares(null, ['s1'], { yes: true, planId: replay.planId });
  assert.equal(run.ok, true);
  assert.equal(ctl.posts, 2);
});

test('R6 初始分享清单不完整时不建立撤销确认、不调用撤销', async (t) => {
  const { api } = makeService(t);
  const ctl = fakeCancel(api, [rec('e1', { lastExpireTime: NOW_SEC - DAY })]);
  ctl.failFetchAt = 1;
  const result = await api.cancelShares(null, null, { expired: true, yes: true });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'incomplete-listing');
  assert.equal(ctl.posts, 0);
  assert.equal(api.plans.all().length, 0);
});
