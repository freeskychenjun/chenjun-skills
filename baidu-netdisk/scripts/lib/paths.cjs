'use strict';

const os = require('node:os');
const path = require('node:path');

function dataRoot() {
  // Keep the historical default shared with pan-login-headed.cjs and existing profiles.
  return path.resolve(process.env.BAIDU_PAN_HOME || path.join(os.homedir(), '.dsh', 'baidu-pan'));
}

function dataPaths(root = dataRoot()) {
  const resolved = path.resolve(root);
  return {
    root: resolved,
    profile: path.join(resolved, 'browser-profile'),
    shots: path.join(resolved, 'shots'),
  };
}

module.exports = { dataRoot, dataPaths };
