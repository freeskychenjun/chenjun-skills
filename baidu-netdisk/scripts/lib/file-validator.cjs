'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const HEAD_BYTES = 512;

function startsWith(buf, bytes) {
  if (buf.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) if (buf[i] !== bytes[i]) return false;
  return true;
}

function begins(buf, text) {
  return buf.subarray(0, text.length).toString('ascii').toLowerCase() === text;
}

// 仅对白名单内的已知格式核验魔数。未知格式（例如 .safetensors/.psd 等）不应当
// 被误杀，退化为“大小核对 + 非 HTML 错误页”的明确较弱证据。
function expectedMagic(ext, head) {
  switch (ext) {
    case '.pdf': return { kind: 'pdf', ok: begins(head, '%pdf-') };
    case '.jpg': case '.jpeg': return { kind: 'jpeg', ok: head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff };
    case '.png': return { kind: 'png', ok: startsWith(head, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) };
    case '.gif': return { kind: 'gif', ok: begins(head, 'gif87a') || begins(head, 'gif89a') };
    case '.webp': return { kind: 'webp', ok: begins(head, 'riff') && head.subarray(8, 12).toString('ascii') === 'WEBP' };
    case '.bmp': return { kind: 'bmp', ok: begins(head, 'bm') };
    case '.zip': case '.docx': case '.xlsx': case '.pptx': case '.epub': case '.apk': case '.jar':
      return { kind: 'zip', ok: head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && [3, 5, 7].includes(head[2]) && [4, 6, 8].includes(head[3]) };
    case '.doc': case '.xls': case '.ppt': case '.msi':
      return { kind: 'ole', ok: startsWith(head, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) };
    case '.7z': return { kind: '7z', ok: startsWith(head, Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) };
    case '.gz': case '.tgz': return { kind: 'gzip', ok: startsWith(head, Buffer.from([0x1f, 0x8b])) };
    case '.bz2': return { kind: 'bzip2', ok: begins(head, 'bzh') };
    case '.rar': return { kind: 'rar', ok: startsWith(head, Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) };
    default: return null;
  }
}

function looksLikeHtml(head) {
  const s = head.toString('utf8').replace(/^\ufeff/, '').trimStart().toLowerCase();
  return s.startsWith('<!doctype html') || s.startsWith('<html') || s.startsWith('<head') || s.startsWith('<body') || s.startsWith('<!--') && s.slice(0, 100).includes('<html');
}

function inspectFile(file, meta = {}) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, reason: 'not-a-file' };
    const head = Buffer.alloc(Math.min(HEAD_BYTES, stat.size));
    fd = fs.openSync(file, 'r');
    if (head.length) fs.readSync(fd, head, 0, head.length, 0);
    const name = String(meta.name || path.basename(file));
    const ext = path.extname(name).toLowerCase();
    const expected = meta.size == null ? null : Number(meta.size);
    if (expected != null && Number.isFinite(expected) && stat.size !== expected) {
      return { ok: false, reason: 'size-mismatch', size: stat.size, expected, level: 'size' };
    }
    if (stat.size === 0 && expected === 0 && !expectedMagic(ext, head)) {
      return { ok: true, level: 'size-only', kind: 'empty-unknown' };
    }
    if (ext !== '.html' && ext !== '.htm' && looksLikeHtml(head)) {
      return { ok: false, reason: 'error-page', size: stat.size, level: 'header' };
    }
    if (ext === '.html' || ext === '.htm') {
      if (!looksLikeHtml(head)) return { ok: false, reason: 'signature-mismatch', kind: 'html' };
      return { ok: true, level: 'signature', kind: 'html', size: stat.size };
    }
    const magic = expectedMagic(ext, head);
    if (magic) {
      if (!magic.ok) return { ok: false, reason: 'signature-mismatch', kind: magic.kind, size: stat.size, level: 'header' };
      return { ok: true, level: 'signature', kind: magic.kind, size: stat.size };
    }
    return { ok: true, level: 'size-only', kind: ext || 'unknown', size: stat.size };
  } catch (e) {
    return { ok: false, reason: 'inspect-failed', message: String(e && e.message || e).slice(0, 160) };
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function makeTempPath(dest) {
  const dir = path.dirname(dest);
  const base = path.basename(dest);
  return path.join(dir, '.' + base + '.dsh-' + process.pid + '-' + randomUUID() + '.part');
}

function removeOwnedTemp(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch (_) {}
}

// 校验后再独占创建目标。已有文件默认保留；临时文件即使在冲突时也只删本次调用产生的路径。
function commitDownloadedFile(tmp, dest, meta = {}) {
  const checked = inspectFile(tmp, { ...meta, name: meta.name || path.basename(dest) });
  if (!checked.ok) {
    removeOwnedTemp(tmp);
    return { ...checked, reason: checked.reason || 'validation-failed' };
  }
  try {
    fs.linkSync(tmp, dest);
    removeOwnedTemp(tmp);
    return { ok: true, dest, size: checked.size, level: checked.level, kind: checked.kind };
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      removeOwnedTemp(tmp);
      return { ok: false, reason: 'destination-exists' };
    }
    if (e && (e.code === 'EXDEV' || e.code === 'EPERM' || e.code === 'ENOTSUP')) {
      try {
        fs.copyFileSync(tmp, dest, fs.constants.COPYFILE_EXCL);
        removeOwnedTemp(tmp);
        return { ok: true, dest, size: checked.size, level: checked.level, kind: checked.kind };
      } catch (e2) {
        removeOwnedTemp(tmp);
        return { ok: false, reason: e2 && e2.code === 'EEXIST' ? 'destination-exists' : 'commit-failed' };
      }
    }
    removeOwnedTemp(tmp);
    return { ok: false, reason: 'commit-failed' };
  }
}

module.exports = { HEAD_BYTES, inspectFile, makeTempPath, removeOwnedTemp, commitDownloadedFile, looksLikeHtml, expectedMagic };
