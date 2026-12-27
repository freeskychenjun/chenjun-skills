'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('v6 评测为合法 JSON、合成样例且覆盖安全相关命令', () => {
  const raw = read('evals/evals.json');
  const data = JSON.parse(raw);
  assert.equal(data.skill_name, 'baidu-netdisk');
  assert.equal(data.version, 6);
  assert.ok(data.evals.length >= 18);
  assert.deepEqual(data.evals.map((e) => e.id), data.evals.map((_, i) => i + 1));
  for (const item of data.evals) {
    assert.ok(item.prompt && item.expected_output);
    assert.ok(Array.isArray(item.assertions) && item.assertions.length >= 3);
    assert.ok(Array.isArray(item.files));
  }
  const text = raw + '\n' + JSON.stringify(data);
  const urls = text.match(/https:\/\/pan\.baidu\.com\/s\/[A-Za-z0-9_-]+/g) || [];
  assert.ok(urls.length >= 1, '保留一个明确标注的合成分享样例');
  assert.ok(urls.every((u) => u === 'https://pan.baidu.com/s/SYNTHETIC_DEMO_ONLY'));
  assert.match(data.note, /合成|离线/);
  assert.match(text, /--json/);
  for (const command of ['list', 'search', 'search-dir', 'resolve', 'download', 'download-dir', 'upload', 'upload-dir',
    'share', 'share-dir', 'shares', 'share-cancel', 'share-check', 'verify', 'login']) {
    assert.ok(text.includes(command), `评测应覆盖 ${command}`);
  }
  assert.doesNotMatch(text, /Administrator|C:\\Users|749111/);
});

test('发布文档同步一次性确认、退出码、默认路径与离线验证边界', () => {
  const skill = read('SKILL.md');
  const readme = read('README.md');
  assert.match(skill, /^---\r?\nname: baidu-netdisk/);
  assert.match(skill, /version: 6/);
  assert.match(skill, /--plan=<planId>/);
  assert.match(skill, /追加 `--yes`/);
  assert.match(skill, /单条.*预览|单条也必须先预览/s);
  assert.match(skill, /share-cancel.*过期|计划过期/);
  for (const code of ['`0`', '`2`', '`3`', '`4`', '`5`', '`6`', '`7`', '`8`', '`9`']) assert.ok(skill.includes(code), code);
  assert.match(skill, /--json.*只有一个 JSON 对象/s);
  assert.match(skill, /\.dsh\\baidu-pan/);
  assert.match(skill, /图片.*不支持/);
  assert.match(skill, /默认 7 天/);
  assert.match(skill, /不重叠|不能替代|不能替代另行授权|不能替代另行授权后的真实网盘验证/s);
  assert.match(readme, /不是真实网盘验证/);
  assert.match(readme, /tests\//);
  assert.match(readme, /node --test tests\/\*\.test\.cjs/);
  assert.match(readme, /UTF-8 BOM/);
  assert.doesNotMatch(skill + readme, /C:\\Users\\Administrator|\.baidu-pan-skill/);
});

test('发布文档不含未脱敏的真实分享样例，参考文档区分历史与当前行为', () => {
  const docs = ['SKILL.md', 'README.md', 'references/internals.md', 'references/pitfalls.md', 'evals/evals.json']
    .map((rel) => read(rel)).join('\n');
  const skill = read('SKILL.md');
  const urls = docs.match(/https:\/\/pan\.baidu\.com\/s\/[A-Za-z0-9_-]+/g) || [];
  assert.ok(urls.every((u) => u === 'https://pan.baidu.com/s/SYNTHETIC_DEMO_ONLY'));
  for (const old of ['nrj1', 'xdsm', '1rUCRU6', '方兆振', '四方井', '廖坊']) assert.ok(!docs.includes(old), `旧敏感样例仍在: ${old}`);
  const internals = read('references/internals.md');
  const pitfalls = read('references/pitfalls.md');
  assert.match(internals, /当前.*实现|调用方向/);
  assert.match(internals, /complete:true/);
  assert.match(read('SKILL.md'), /`verified` 是 `created` 的子集/);
  assert.match(pitfalls, /历史|线上.*变化/);
  assert.match(pitfalls.replace(/\*\*/g, ''), /队列为空且在途数为 0/);
  assert.match(pitfalls, /错码也能进入/);
});

test('返工文档同步：并发仅四档、索引逐词 AND 与专用上传控件描述准确', () => {
  const skill = read('SKILL.md');
  const readme = read('README.md');
  const internals = read('references/internals.md');
  const pitfalls = read('references/pitfalls.md');
  for (const [name, text] of Object.entries({ skill, readme, internals, pitfalls })) {
    assert.match(text, /1\/2\/4\/8/, `${name} 应列明允许的并发档`);
    assert.doesNotMatch(text, /1(?:\.\.|–|-)8/, `${name} 不应把并发写成任意 1–8`);
  }
  assert.match(skill, /逐词/);
  assert.match(skill, /本地.*AND|AND.*本地/);
  assert.match(readme, /逐词/);
  assert.match(readme, /本地.*AND|AND.*本地/);
  assert.match(pitfalls, /逐词/);
  assert.match(internals, /逐词/);
  assert.match(internals, /路径\s*\+\s*fs_id|path\s*\+\s*fs_id/i);
  assert.match(skill + readme, /完整遍历只用于显式|完整遍历仅用于明确|不是关键词解析的.*兜底/);
  assert.doesNotMatch(internals, /可见专用项|可见的专用项/);
  assert.match(internals, /不以可见性作为筛选/);
});
