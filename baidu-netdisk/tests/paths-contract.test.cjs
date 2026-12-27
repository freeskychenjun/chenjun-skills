'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { dataPaths } = require('../scripts/lib/paths.cjs');

test('默认数据目录沿用 .dsh/baidu-pan，可用 BAIDU_PAN_HOME 覆盖', () => {
  const old = process.env.BAIDU_PAN_HOME;
  try {
    delete process.env.BAIDU_PAN_HOME;
    const root = path.join(os.homedir(), '.dsh', 'baidu-pan');
    assert.deepEqual(dataPaths(), {
      root: path.resolve(root),
      profile: path.join(path.resolve(root), 'browser-profile'),
      shots: path.join(path.resolve(root), 'shots'),
    });
    const isolated = path.join(os.tmpdir(), 'synthetic-baidu-pan-home');
    process.env.BAIDU_PAN_HOME = isolated;
    assert.equal(dataPaths().root, path.resolve(isolated));
  } finally {
    if (old === undefined) delete process.env.BAIDU_PAN_HOME;
    else process.env.BAIDU_PAN_HOME = old;
  }
});
