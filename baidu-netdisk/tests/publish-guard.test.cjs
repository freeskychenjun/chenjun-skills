'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tempRoot } = require('./support/fakes.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'publish.ps1');
const isWindows = process.platform === 'win32';

function runPublish(extra) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...extra], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
}

function outputOf(r) {
  return String(r.stdout || '') + '\n' + String(r.stderr || '');
}

test('发布脚本保持 PowerShell 5.1 可解析的 UTF-8 BOM', { skip: !isWindows }, () => {
  const bytes = fs.readFileSync(SCRIPT);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    "$err=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PUBLISH_PARSE_FILE,[ref]$null,[ref]$err); if($err.Count){ $err | ForEach-Object { $_.Message }; exit 1 }"],
  { encoding: 'utf8', timeout: 30000, env: { ...process.env, PUBLISH_PARSE_FILE: SCRIPT } });
  assert.equal(r.status, 0, outputOf(r));
});

test('发布 DryRun 只允许已显式确认的临时技能目录，并且只读', { skip: !isWindows }, (t) => {
  const target = tempRoot(t);
  fs.writeFileSync(path.join(target, 'SKILL.md'), '---\nname: baidu-netdisk\n---\nsynthetic old skill\n');
  fs.writeFileSync(path.join(target, 'stale.txt'), 'keep until real publish\n');
  const denied = runPublish(['-DryRun', '-AllowDirty', '-Target', target]);
  assert.notEqual(denied.status, 0);
  assert.match(outputOf(denied), /publish-target-not-confirmed/);
  const ok = runPublish(['-DryRun', '-AllowDirty', '-ConfirmNonStandardTarget', '-Target', target]);
  assert.equal(ok.status, 0, outputOf(ok));
  assert.equal(fs.readFileSync(path.join(target, 'stale.txt'), 'utf8'), 'keep until real publish\n');
  assert.equal(fs.existsSync(path.join(target, 'scripts')), false);
});

test('发布防护拒绝指回源码、互相包含及伪装成技能目录的目标', { skip: !isWindows }, (t) => {
  const cases = [
    { target: ROOT, token: 'publish-target-equals-source' },
    { target: path.join(ROOT, 'scripts', '__publish_guard_must_not_exist__'), token: 'publish-target-inside-source' },
    { target: path.dirname(ROOT), token: 'publish-target-contains-source' },
  ];
  for (const item of cases) {
    const r = runPublish(['-DryRun', '-AllowDirty', '-ConfirmNonStandardTarget', '-Target', item.target]);
    assert.notEqual(r.status, 0, item.token);
    assert.match(outputOf(r), new RegExp(item.token));
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', '__publish_guard_must_not_exist__')), false);
  const nonSkill = tempRoot(t);
  fs.writeFileSync(path.join(nonSkill, 'unrelated.txt'), 'must remain\n');
  const r = runPublish(['-DryRun', '-AllowDirty', '-ConfirmNonStandardTarget', '-Target', nonSkill]);
  assert.notEqual(r.status, 0);
  assert.match(outputOf(r), /publish-target-not-skill-directory/);
  assert.equal(fs.readFileSync(path.join(nonSkill, 'unrelated.txt'), 'utf8'), 'must remain\n');
});

test('发布防护解析 junction，目标指回源码时拒绝', { skip: !isWindows }, (t) => {
  const box = tempRoot(t);
  const link = path.join(box, 'baidu-netdisk');
  try { fs.symlinkSync(ROOT, link, 'junction'); }
  catch (e) { t.skip('此环境不能创建 junction: ' + e.code); return; }
  t.after(() => { try { fs.rmdirSync(link); } catch {} });
  const r = runPublish(['-DryRun', '-AllowDirty', '-ConfirmNonStandardTarget', '-Target', link]);
  assert.notEqual(r.status, 0);
  assert.match(outputOf(r), /publish-target-equals-source|publish-target-inside-source|publish-target-contains-source/);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'pan.cjs')), true);
});
