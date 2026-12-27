'use strict';

// 只含判断与规范化逻辑；浏览器/网络操作在 pan-service.cjs 中通过可替换边界调用。

function normalizeRemoteDir(value) {
  const raw = String(value == null ? '/' : value).replace(/\\/g, '/').trim();
  const parts = raw.split('/').filter(Boolean);
  return parts.length ? '/' + parts.join('/') : '/';
}

function parentDir(remotePath) {
  const norm = normalizeRemoteDir(remotePath);
  if (norm === '/') return '/';
  const at = norm.lastIndexOf('/');
  return at <= 0 ? '/' : norm.slice(0, at);
}

function joinRemote(dir, name) {
  const parent = normalizeRemoteDir(dir);
  const leaf = String(name || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  if (!leaf) return parent;
  return parent === '/' ? '/' + leaf : parent + '/' + leaf;
}

function remoteName(remotePath) {
  const norm = normalizeRemoteDir(remotePath);
  return norm === '/' ? '' : norm.slice(norm.lastIndexOf('/') + 1);
}

function fileKey(item) {
  if (!item || typeof item !== 'object') return null;
  const id = item.fs_id != null ? item.fs_id : item.fsid;
  return id == null || id === '' ? null : String(id);
}

function shareKey(item) {
  if (!item || typeof item !== 'object') return null;
  const id = item.shareId != null ? item.shareId : item.shareid;
  return id == null || id === '' ? null : String(id);
}

function targetSnapshot(item) {
  if (!item || typeof item !== 'object') return null;
  const path = item.path ? normalizeRemoteDir(item.path) : joinRemote(parentDir(item.path || ''), item.name || item.server_filename || '');
  const name = item.name || item.server_filename || remoteName(path);
  return {
    fs_id: item.fs_id != null ? String(item.fs_id) : (item.fsId != null ? String(item.fsId) : null),
    path,
    name,
    size: Number.isFinite(Number(item.size)) ? Number(item.size) : null,
    isdir: !!item.isdir,
  };
}

function sameTarget(a, b) {
  const x = targetSnapshot(a);
  const y = targetSnapshot(b);
  if (!x || !y || !x.fs_id || !y.fs_id) return false;
  return x.fs_id === y.fs_id && x.path === y.path && x.name === y.name &&
    x.size === y.size && x.isdir === y.isdir;
}

// R1 的核心：精确同名只有在唯一且索引完整时才能自动选择。
// 返回候选而不是调用方只取 exact[0]，避免搜索截断或同名时静默点错。
function pickTarget(result, kw) {
  const r = result || {};
  const exact = Array.isArray(r.exact) ? r.exact : [];
  const matched = Array.isArray(r.matched) ? r.matched : [];
  const candidates = exact.length ? exact : matched;
  if (r.capped) {
    return { ok: false, reason: 'incomplete-index', candidates: candidates.slice() };
  }
  if (exact.length === 1) return { ok: true, meta: exact[0] };
  if (exact.length > 1) {
    return { ok: false, reason: 'ambiguous', exact: true, candidates: exact.slice() };
  }
  if (matched.length === 1) return { ok: true, meta: matched[0] };
  if (!matched.length) return { ok: false, reason: 'not-found', candidates: [] };
  return { ok: false, reason: 'ambiguous', exact: false, candidates: matched.slice() };
}

function sameString(a, b) {
  return a != null && b != null && String(a) === String(b);
}

// 执行前重新读取父目录后，确认 ID、路径、名称（以及记录的大小/类型）没有变化。
function validateTargetSnapshot(expected, currentList) {
  const want = targetSnapshot(expected);
  if (!want || !want.fs_id) return { ok: false, reason: 'invalid-target' };
  const found = (Array.isArray(currentList) ? currentList : []).filter((x) => sameString(fileKey(x), want.fs_id));
  if (!found.length) return { ok: false, reason: 'target-missing' };
  if (found.length > 1) return { ok: false, reason: 'target-duplicate-id' };
  const got = targetSnapshot(found[0]);
  if (got.path !== want.path || got.name !== want.name) return { ok: false, reason: 'target-changed', expected: want, got };
  if (want.size != null && got.size !== want.size) return { ok: false, reason: 'target-changed', expected: want, got };
  if (want.isdir !== got.isdir) return { ok: false, reason: 'target-changed', expected: want, got };
  // 同一个父目录里即使只召回了一个 ID，只要真实列表还有另一个同名项，
  // 后续基于名称的点击就可能命中另一条。DOM 无法区分时必须在写入前拒绝。
  const sameName = (Array.isArray(currentList) ? currentList : [])
    .map(targetSnapshot)
    .filter((item) => item && item.name === got.name);
  if (sameName.length > 1) return { ok: false, reason: 'target-ambiguous-name', name: got.name, candidates: sameName };
  return { ok: true, meta: got };
}

function parseRemotePath(value) {
  if (value == null || value === '') return { ok: false, reason: 'missing-path' };
  const raw = String(value);
  if (!raw.startsWith('/') || raw.includes('\0')) return { ok: false, reason: 'path-must-be-absolute' };
  const norm = normalizeRemoteDir(raw);
  if (norm === '/') return { ok: false, reason: 'file-path-required' };
  return { ok: true, path: norm, dir: parentDir(norm), name: remoteName(norm) };
}

function hasMoreOf(j) {
  if (!Object.prototype.hasOwnProperty.call(j || {}, 'has_more')) return null;
  const v = j.has_more;
  if (v === true || v === 1 || v === '1' || v === 'true') return true;
  if (v === false || v === 0 || v === '0' || v === 'false') return false;
  return null;
}

// 通用分页收集器。终止只信服务端明确的 has_more=false、达到 count、或非满页；
// 满页后出现整页重复、缺稳定 ID、超时、请求异常、页数上限都明确标 complete=false。
async function collectPaged(fetchPage, opts = {}) {
  const num = Math.max(1, Number(opts.num) || 500);
  const maxPages = Math.max(1, Number(opts.maxPages) || 100);
  const keyOf = opts.keyOf || fileKey;
  const map = opts.map || ((x) => x);
  const list = [];
  const seen = new Set();
  let count = null;
  let pages = 0;
  let complete = false;
  let reason = 'not-started';
  let errno = 0;
  for (let page = 1; page <= maxPages; page++) {
    let j;
    try {
      j = await fetchPage(page, num);
    } catch (e) {
      return { errno: -1, list, count, pages, complete: false, reason: 'request-failed', message: String(e && e.message || e).slice(0, 240) };
    }
    pages = page;
    if (!j || typeof j !== 'object' || typeof j.errno !== 'number') {
      return { errno: -1, list, count, pages, complete: false, reason: 'invalid-response' };
    }
    errno = j.errno;
    if (j.errno !== 0) {
      return { errno: j.errno, msg: j.show_msg || j.msg || '', list, count, pages, complete: false, reason: 'api-error' };
    }
    if (!Array.isArray(j.list)) {
      return { errno: 0, list, count, pages, complete: false, reason: 'invalid-list' };
    }
    if (j.count != null && Number.isFinite(Number(j.count)) && Number(j.count) >= 0) count = Number(j.count);
    const batch = j.list;
    let fresh = 0;
    for (const item of batch) {
      const key = keyOf(item);
      if (key == null || key === '') {
        return { errno: 0, list, count, pages, complete: false, reason: 'missing-stable-id' };
      }
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(map(item));
      fresh++;
    }
    if (batch.length > 0 && fresh === 0) {
      return { errno: 0, list, count, pages, complete: false, reason: 'duplicate-page' };
    }
    const more = hasMoreOf(j);
    if (batch.length === 0) {
      if (more === true) return { errno: 0, list, count, pages, complete: false, reason: 'empty-page-with-more' };
      if (count != null && list.length < count) return { errno: 0, list, count, pages, complete: false, reason: 'count-mismatch' };
      complete = true;
      reason = 'empty-page';
      break;
    }
    if (more === false) {
      complete = true;
      reason = 'has-more-false';
      break;
    }
    if (count != null && list.length >= count) {
      complete = true;
      reason = 'count-reached';
      break;
    }
    if (batch.length < num) {
      if (more === true) continue;
      complete = true;
      reason = 'short-page';
      break;
    }
  }
  if (!complete) reason = 'page-cap';
  return { errno, list, count, pages, complete, reason };
}

function collectDirectoryPages(fetchPage, opts = {}) {
  return collectPaged(fetchPage, {
    num: 500,
    maxPages: opts.maxPages || 100,
    keyOf: fileKey,
    map: (f) => ({
      name: f.server_filename != null ? f.server_filename : (f.name || ''),
      size: f.size == null ? null : Number(f.size),
      fs_id: f.fs_id != null ? String(f.fs_id) : null,
      isdir: !!f.isdir,
      path: f.path ? normalizeRemoteDir(f.path) : null,
    }),
    ...opts,
  });
}

function collectSharePages(fetchPage, opts = {}) {
  return collectPaged(fetchPage, {
    num: 100,
    maxPages: opts.maxPages || 20,
    keyOf: shareKey,
    map: (x) => x,
    ...opts,
  });
}

module.exports = {
  normalizeRemoteDir,
  parentDir,
  joinRemote,
  remoteName,
  fileKey,
  shareKey,
  targetSnapshot,
  sameTarget,
  pickTarget,
  validateTargetSnapshot,
  parseRemotePath,
  hasMoreOf,
  collectPaged,
  collectDirectoryPages,
  collectSharePages,
};
