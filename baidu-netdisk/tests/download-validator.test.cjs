'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function load() {
  return require('../scripts/lib/file-validator.cjs');
}

function fixture(name, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-dl-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return { dir, file, size: fs.statSync(file).size };
}

test('共享下载校验器接受合法 PDF、OLE 与普通文本', () => {
  const { inspectFile } = load();
  const pdf = fixture('a.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n%%EOF\n', 'utf8'));
  assert.equal(inspectFile(pdf.file, { name: 'a.pdf', size: pdf.size }).ok, true);
  const ole = fixture('a.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
  assert.equal(inspectFile(ole.file, { name: 'a.doc', size: ole.size }).ok, true);
  const txt = fixture('a.txt', '普通中文文本，不是网页\n');
  const r = inspectFile(txt.file, { name: 'a.txt', size: txt.size });
  assert.equal(r.ok, true);
  assert.equal(r.level, 'size-only');
});

test('共享下载校验器识别 HTML 错误页伪装的 PDF 和文本错误响应', () => {
  const { inspectFile } = load();
  const fake = fixture('伪装.pdf', '<!DOCTYPE html><html><title>下载失败</title><body>请登录</body></html>');
  const r1 = inspectFile(fake.file, { name: '伪装.pdf', size: fake.size });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'error-page');
  const txt = fixture('错误.txt', '  <html><body>403 Forbidden</body></html>');
  assert.equal(inspectFile(txt.file, { name: '错误.txt', size: txt.size }).reason, 'error-page');
});

test('共享下载校验器识别截断、符号错误和未知扩展名', () => {
  const { inspectFile } = load();
  const cut = fixture('截断.pdf', Buffer.from('%PDF-1.4\n短'));
  assert.equal(inspectFile(cut.file, { name: '截断.pdf', size: cut.size + 200 }).reason, 'size-mismatch');
  const badPng = fixture('坏.png', Buffer.from('not a png file but long enough', 'utf8'));
  assert.equal(inspectFile(badPng.file, { name: '坏.png', size: badPng.size }).ok, false);
  const unknown = fixture('数据.zzz', Buffer.alloc(128, 7));
  const r = inspectFile(unknown.file, { name: '数据.zzz', size: 128 });
  assert.equal(r.ok, true);
  assert.equal(r.level, 'size-only');
});

test('校验通过后独占落盘，冲突不覆盖且清理自己的临时文件', () => {
  const { inspectFile, commitDownloadedFile, makeTempPath } = load();
  const src = fixture('new.pdf', Buffer.from('%PDF-1.4\nok\n%%EOF\n'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-dest-'));
  const dest = path.join(dir, '目标.pdf');
  fs.writeFileSync(dest, 'KEEP-OLD');
  const tmp1 = makeTempPath(dest);
  fs.copyFileSync(src.file, tmp1);
  assert.equal(inspectFile(tmp1, { name: '目标.pdf', size: src.size }).ok, true);
  const conflict = commitDownloadedFile(tmp1, dest, { name: '目标.pdf', size: src.size });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'destination-exists');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'KEEP-OLD');
  assert.equal(fs.existsSync(tmp1), false);

  const tmp2 = makeTempPath(dest + '.new');
  fs.copyFileSync(src.file, tmp2);
  const ok = commitDownloadedFile(tmp2, dest + '.new', { name: '目标.pdf', size: src.size });
  assert.equal(ok.ok, true);
  assert.equal(fs.existsSync(tmp2), false);
  assert.equal(fs.readFileSync(dest + '.new', 'utf8'), fs.readFileSync(src.file, 'utf8'));
});
