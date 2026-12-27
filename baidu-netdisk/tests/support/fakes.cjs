'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function tempRoot(t, prefix = 'baidu-pan-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeService(t, overrides = {}) {
  const root = tempRoot(t);
  const clock = {
    now: 1700000000000,
    advance(ms) { this.now += Math.max(0, Number(ms) || 0); },
  };
  const logs = [];
  const { createPanService } = require('../../scripts/lib/pan-service.cjs');
  const api = createPanService({
    root,
    now: () => clock.now,
    sleep: async (ms) => { clock.now += Math.max(1, Number(ms) || 1); },
    log: (msg) => logs.push(String(msg)),
    pollMs: 5,
    actionTimeoutMs: 120,
    uploadTimeoutMs: 25,
    shareProbeTimeoutMs: 40,
    planTtlMs: 60000,
    ...overrides,
  });
  return { api, root, clock, logs };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeText(file, value, encoding = 'utf8') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value, encoding);
}

function listPartFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) out.push(...listPartFiles(file));
    else if (name.endsWith('.part')) out.push(file);
  }
  return out;
}

module.exports = { tempRoot, makeService, readJson, writeText, listPartFiles };
