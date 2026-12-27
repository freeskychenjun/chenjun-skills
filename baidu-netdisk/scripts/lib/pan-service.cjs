'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('./pan-core.cjs');
const validator = require('./file-validator.cjs');
const { createPlanStore, sameJson } = require('./plan-store.cjs');
const shareVerify = require('./share-verify.cjs');
const { walkRemote } = require('./walk.cjs');
const dataPaths = require('./paths.cjs');

const SAFE_PASSWORD = 'abcdefghjkmnpqrstuvwxyz23456789';
const VALID_PERIODS = new Set(['1', '7', '30', '365', '0']);
// 页面地址使用数字分类值；CLI/状态仍用稳定的英文名称。image 从不属于可导航分类。
const CATEGORY_VALUES = Object.freeze({ all: 'all', video: '1', audio: '2', doc: '4', other: '6', bt: '7' });
const CATEGORY_NAMES = Object.freeze(Object.keys(CATEGORY_VALUES).reduce((map, name) => {
  map[CATEGORY_VALUES[name]] = name;
  return map;
}, {}));
const MAX_PAGES = 200;
const EMPTY_STABLE_POLLS = 3;

function categoryNameFromValue(raw) {
  return CATEGORY_NAMES[String(raw == null ? '' : raw)] || '';
}

function categoryValueForName(raw) {
  const name = String(raw == null ? 'all' : raw).trim().toLowerCase() || 'all';
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_VALUES, name)) {
    return { ok: false, name, reason: name === 'image' ? 'unsupported-category' : 'invalid-category' };
  }
  return { ok: true, name, value: CATEGORY_VALUES[name] };
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

function safeFilePart(value) {
  return String(value == null ? '' : value).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'item';
}

function validUiPath(raw) {
  const value = String(raw == null ? '' : raw);
  if (value === '' || value === '/') return { ok: true, path: '/' };
  if (!value.startsWith('/') || /[\u0000\\]/.test(value)) return { ok: false, path: '/' };
  const trimmed = value.replace(/\/+$/, '');
  const parts = trimmed.split('/').slice(1);
  if (!trimmed || parts.some((part) => !part || part === '.' || part === '..')) return { ok: false, path: '/' };
  const norm = core.normalizeRemoteDir(trimmed);
  return norm === trimmed ? { ok: true, path: norm } : { ok: false, path: '/' };
}

function namesCompatible(actual, expected) {
  if (!Array.isArray(expected)) return true;
  const seen = new Set(Array.isArray(actual) ? actual : []);
  const wanted = new Set(expected);
  if (wanted.size === 0) return seen.size === 0;
  if (seen.size === 0) return false;
  for (const name of seen) if (!wanted.has(name)) return false;
  return true;
}

async function reloadOrGoto(page, url, api) {
  let current = '';
  try { current = typeof page.url === 'function' ? page.url() : page.mainFrame().url(); } catch (_) {}
  let sameMainDocument = false;
  try {
    const before = new URL(current);
    const target = new URL(url);
    // SPA 的目录/分类都只改变 hash；同文档 goto 不会替换旧 DOM，必须显式刷新后重新取证。
    sameMainDocument = before.protocol === 'https:' && before.origin === 'https://pan.baidu.com' &&
      before.pathname === '/disk/main' && target.origin === 'https://pan.baidu.com' && target.pathname === '/disk/main';
  } catch (_) {}
  // 先让 hash 路由更新到目标；若浏览器按同文档处理，再 reload 取得与目标对应的新 DOM。
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: api.actionTimeoutMs });
  if (sameMainDocument) await page.reload({ waitUntil: 'domcontentloaded', timeout: api.actionTimeoutMs });
}

function watchCategoryApi(page, expectedValue) {
  const expected = String(expectedValue == null ? '' : expectedValue);
  let evidence = { observed: false, infoCount: null, errno: null };
  let chain = Promise.resolve();
  let attached = false;
  const onResponse = (response) => {
    chain = chain.then(async () => {
      let rawUrl = '';
      try { rawUrl = String(typeof response.url === 'function' ? response.url() : ''); } catch (_) { return; }
      let parsed = null;
      try { parsed = new URL(rawUrl); } catch (_) { return; }
      if (parsed.origin !== 'https://pan.baidu.com' || parsed.pathname !== '/api/categorylist') return;
      if (String(parsed.searchParams.get('category') || '') !== expected) return;
      const pageNo = parsed.searchParams.get('page');
      if (pageNo != null && pageNo !== '' && pageNo !== '1') return;
      let status = 0;
      try { status = typeof response.status === 'function' ? Number(response.status()) : 0; } catch (_) { return; }
      if (status !== 200) return;
      let body = null;
      try { body = typeof response.json === 'function' ? await response.json() : null; } catch (_) { return; }
      if (!body || Number(body.errno) !== 0 || !Array.isArray(body.info)) return;
      evidence = { observed: true, infoCount: body.info.length, errno: 0 };
    }).catch(() => {});
  };
  try {
    if (page && typeof page.on === 'function') {
      page.on('response', onResponse);
      attached = true;
    }
  } catch (_) { attached = false; }
  return {
    snapshot() { return { ...evidence }; },
    async settle() { await chain; return { ...evidence }; },
    dispose() {
      if (!attached) return;
      try {
        if (typeof page.removeListener === 'function') page.removeListener('response', onResponse);
        else if (typeof page.off === 'function') page.off('response', onResponse);
      } catch (_) {}
    },
  };
}

function classifyLaunchError(error) {
  const message = String(error && error.message ? error.message : error || '');
  if (/ProcessSingleton|SingletonLock|user data directory is already in use|profile.{0,20}in use/i.test(message)) {
    return { ok: false, status: 'profile-in-use', reason: 'profile-in-use' };
  }
  return { ok: false, status: 'browser-launch-failed', reason: 'browser-launch-failed' };
}

function createPanService(options = {}) {
  const defaults = dataPaths.dataPaths(options.root);
  const root = defaults.root;
  const api = {
    root,
    profileDir: options.profileDir || defaults.profile,
    shotsDir: options.shotsDir || defaults.shots,
    now: options.now || Date.now,
    sleep: options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    log: options.log || ((msg) => console.log(msg)),
    pollMs: Number(options.pollMs) || 200,
    actionTimeoutMs: Number(options.actionTimeoutMs) || 15000,
    networkTimeoutMs: Number(options.networkTimeoutMs) > 0 ? Number(options.networkTimeoutMs) : 30000,
    uploadTimeoutMs: Number(options.uploadTimeoutMs) || 60000,
    shareProbeTimeoutMs: Number(options.shareProbeTimeoutMs) || 30000,
    planTtlMs: Number(options.planTtlMs) || 10 * 60 * 1000,
    maxPages: Number(options.maxPages) || MAX_PAGES,
    serverNowMs: null,
  };
  fs.mkdirSync(root, { recursive: true });
  api.plans = createPlanStore(root, { now: api.now, defaultTtlMs: api.planTtlMs });

  api.writeJson = function writeJson(name, value) {
    const file = path.join(root, name);
    fs.mkdirSync(root, { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    return file;
  };

  api.readLedger = function readLedger(name) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
      return Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed.entries) ? parsed.entries : (Array.isArray(parsed.items) ? parsed.items : []));
    } catch (_) {
      return [];
    }
  };

  api.appendLedger = function appendLedger(name, entry) {
    const rows = api.readLedger(name);
    rows.push(entry);
    api.writeJson(name, rows);
    return entry;
  };

  api.updateLedger = function updateLedger(name, match, patch) {
    const rows = api.readLedger(name);
    let changed = 0;
    for (let i = 0; i < rows.length; i += 1) {
      if (match(rows[i])) {
        rows[i] = { ...rows[i], ...patch };
        changed += 1;
      }
    }
    if (changed) api.writeJson(name, rows);
    return changed;
  };

  api.waitFor = async function waitFor(predicate, opts = {}) {
    const timeout = opts.timeoutMs == null ? api.actionTimeoutMs : Number(opts.timeoutMs);
    const deadline = api.now() + Math.max(0, timeout);
    for (;;) {
      let value = null;
      try { value = await predicate(); } catch (_) { value = null; }
      if (value) return value;
      if (api.now() >= deadline) return null;
      await api.sleep(api.pollMs);
    }
  };

  // --- Browser/API boundary. Tests replace these methods; production routes stay here. ---
  api.getToken = async function getToken(page) {
    if (api._bdstoken) return api._bdstoken;
    const token = await page.evaluate(async ({ timeoutMs }) => {
      const controller = new AbortController();
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { controller.abort(); } catch (_) {}
          reject(new Error('network-timeout'));
        }, timeoutMs);
      });
      try {
        const r = await Promise.race([
          fetch('/api/gettemplatevariable?fields=' + encodeURIComponent('["bdstoken"]'), {
            credentials: 'include', signal: controller.signal,
          }),
          timeout,
        ]);
        const j = await Promise.race([r.json(), timeout]);
        return j && j.result && j.result.bdstoken ? j.result.bdstoken : '';
      } catch (_) { return ''; }
      finally { if (timer !== null) clearTimeout(timer); }
    }, { timeoutMs: api.networkTimeoutMs });
    api._bdstoken = token || '';
    return api._bdstoken;
  };

  api.requestJson = async function requestJson(page, url, request = {}) {
    const raw = await page.evaluate(async ({ url, request, timeoutMs }) => {
      const controller = new AbortController();
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { controller.abort(); } catch (_) {}
          reject(new Error('network-timeout'));
        }, timeoutMs);
      });
      try {
        const r = await Promise.race([
          fetch(url, {
            credentials: 'include',
            method: request.method || 'GET',
            headers: request.headers || undefined,
            body: request.body == null ? undefined : request.body,
            signal: controller.signal,
          }),
          timeout,
        ]);
        const text = await Promise.race([r.text(), timeout]);
        return { httpStatus: r.status, text };
      } catch (e) {
        return { httpStatus: 0, text: '', error: controller.signal.aborted ? 'network-timeout' : String(e && e.message || e) };
      }
      finally { if (timer !== null) clearTimeout(timer); }
    }, { url, request, timeoutMs: api.networkTimeoutMs });
    let json = null;
    try { json = JSON.parse(raw.text); } catch (_) {}
    return { ...raw, json };
  };

  api.apiList = async function apiList(page, dir, opts = {}) {
    const token = await api.getToken(page);
    const num = Math.max(1, Number(opts.num) || 500);
    const pageNo = Math.max(1, Number(opts.pageNo) || 1);
    const query = 'order=name&desc=0&showempty=0&web=1&page=' + pageNo + '&num=' + num +
      '&dir=' + encodeURIComponent(dir) + '&bdstoken=' + encodeURIComponent(token) +
      '&clienttype=0&app_id=250528&channel=chunlei';
    const r = await api.requestJson(page, '/api/list?' + query);
    if (!r.json || typeof r.json !== 'object') return { errno: -1, list: [], reason: 'invalid-response', httpStatus: r.httpStatus };
    return r.json;
  };

  api.apiListAll = async function apiListAll(page, dir) {
    const norm = core.normalizeRemoteDir(dir);
    const collected = await core.collectDirectoryPages(
      async (pageNo, num) => api.apiList(page, norm, { pageNo, num }),
      { maxPages: api.maxPages, num: 500 },
    );
    const list = Array.isArray(collected.list) ? collected.list : [];
    const files = list.map((item) => ({ ...item, path: core.joinRemote(norm, item.name) }));
    return { ...collected, dir: norm, files };
  };

  api.findTargets = async function findTargets(page, keyword) {
    const keywords = parseKeywords(keyword);
    if (!keywords.length) return { capped: false, complete: true, reason: 'missing-keyword', exact: [], matched: [], recalled: 0 };
    let found = null;
    try {
      // 关键词解析的常规路径是逐词索引召回，不再从根目录递归整棵网盘。
      found = keywords.length === 1
        ? await api.apiSearch(page, keywords[0], '/')
        : await api.apiSearchMulti(page, keywords, '/');
    } catch (_) { found = null; }
    if (!found || Number(found.errno) !== 0) {
      return {
        capped: true, complete: false, reason: 'index-api-error', errno: found && found.errno,
        exact: [], matched: [], recalled: 0, recalledRaw: 0, pages: 0, kwCount: keywords.length, source: 'search-index',
      };
    }
    const seen = new Set();
    const recalled = [];
    let invalidIdentity = false;
    for (const item of Array.isArray(found.list) ? found.list : []) {
      const key = indexItemKey(item);
      if (!key) { invalidIdentity = true; continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      recalled.push(item);
    }
    const pages = Number(found.pages) || 0;
    const recalledRaw = found.recalledRaw == null ? recalled.length : found.recalledRaw;
    // 只有接口明确说“未达到上限”才继续；旧/不完整返回值不能默认为完整召回。
    const capped = found.capped !== false || invalidIdentity;
    if (capped) {
      return {
        capped: true, complete: false, reason: 'index-capped', exact: [], matched: [],
        recalled: recalled.length, recalledRaw, pages, kwCount: keywords.length, source: 'search-index',
      };
    }
    const words = keywords.map((word) => word.toLowerCase());
    const exact = [];
    const matched = [];
    for (const item of recalled) {
      if (!item || item.isdir) continue;
      const name = String(item.name || '').toLowerCase();
      if (!words.every((word) => name.includes(word))) continue;
      if (words.length === 1 && name === words[0]) exact.push(item);
      else matched.push(item);
    }
    return {
      capped: false, complete: true, reason: null, exact, matched, recalled: recalled.length,
      recalledRaw, pages, scanned: recalled.length, kwCount: keywords.length, source: 'search-index',
    };
  };

  api.verifyTargetSnapshot = async function verifyTargetSnapshot(page, meta) {
    if (!meta || !meta.path || meta.fs_id == null) return { ok: false, reason: 'invalid-target' };
    const dir = core.parentDir(meta.path);
    const listing = await api.apiListAll(page, dir);
    if (!listing || listing.errno !== 0 || !listing.complete) {
      return { ok: false, reason: listing && listing.errno !== 0 ? 'api-error' : 'incomplete-listing' };
    }
    const checked = core.validateTargetSnapshot(meta, listing.files || []);
    if (!checked.ok) return checked;
    const got = checked.meta || listing.files.find((x) => String(x.fs_id) === String(meta.fs_id));
    return {
      ok: true,
      meta: { ...got, path: core.joinRemote(dir, got.name) },
      names: (listing.files || []).map((item) => String(item.name)),
    };
  };

  api.resolveTarget = async function resolveTarget(page, spec = {}) {
    if (spec.fsId != null && !spec.remotePath) return { ok: false, reason: 'need-remote-path' };
    if (spec.remotePath != null && spec.remotePath !== '') {
      const parsed = core.parseRemotePath(spec.remotePath);
      if (!parsed.ok) return parsed;
      const listing = await api.apiListAll(page, parsed.dir);
      if (!listing || listing.errno !== 0 || !listing.complete) {
        return { ok: false, reason: listing && listing.errno !== 0 ? 'api-error' : 'incomplete-listing' };
      }
      const files = listing.files || [];
      const names = files.filter((f) => f.name === parsed.name);
      if (spec.fsId != null) {
        const byId = names.filter((f) => String(f.fs_id) === String(spec.fsId));
        if (!byId.length) {
          const anyId = files.find((f) => String(f.fs_id) === String(spec.fsId));
          return { ok: false, reason: anyId ? 'target-id-mismatch' : 'not-found' };
        }
        if (byId.length > 1) return { ok: false, reason: 'ambiguous' };
        if (byId[0].isdir) return { ok: false, reason: 'not-a-file' };
        const meta = { ...byId[0], path: core.joinRemote(parsed.dir, byId[0].name) };
        const checked = await api.verifyTargetSnapshot(page, meta);
        return checked.ok ? { ok: true, meta: checked.meta } : { ok: false, reason: checked.reason, meta: checked.got };
      }
      const candidates = names.filter((f) => !f.isdir);
      if (!candidates.length) return { ok: false, reason: names.length ? 'not-a-file' : 'not-found' };
      if (candidates.length > 1) return { ok: false, reason: 'ambiguous' };
      const meta = { ...candidates[0], path: core.joinRemote(parsed.dir, candidates[0].name) };
      const checked = await api.verifyTargetSnapshot(page, meta);
      return checked.ok ? { ok: true, meta: checked.meta } : { ok: false, reason: checked.reason, meta: checked.got };
    }
    if (spec.keyword) {
      const result = await api.findTargets(page, spec.keyword);
      if (!result || result.capped) return { ok: false, reason: 'incomplete-index' };
      const exact = Array.isArray(result.exact) ? result.exact : [];
      const matched = Array.isArray(result.matched) ? result.matched : [];
      if (exact.length > 1) return { ok: false, reason: 'ambiguous', candidates: exact };
      if (!exact.length && matched.length !== 1) {
        return matched.length ? { ok: false, reason: 'ambiguous', candidates: matched } : { ok: false, reason: 'not-found' };
      }
      const selected = exact.length === 1 ? exact[0] : matched[0];
      const meta = { ...selected, path: selected.path || '' };
      if (!meta.path) return { ok: false, reason: 'invalid-target-path' };
      const checked = await api.verifyTargetSnapshot(page, meta);
      return checked.ok ? { ok: true, meta: checked.meta } : { ok: false, reason: checked.reason, meta: checked.got };
    }
    return { ok: false, reason: 'target-spec-required' };
  };

  function parseKeywords(value) {
    const list = Array.isArray(value) ? value : [value];
    return Array.from(new Set(list.flatMap((part) => String(part == null ? '' : part).split(/[\s,，]+/)).map((x) => x.trim()).filter(Boolean)));
  }

  function indexItemKey(item) {
    if (!item || !item.path || item.fs_id == null || String(item.fs_id) === '') return null;
    return String(item.path) + '\u0000' + String(item.fs_id);
  }

  api.apiSearch = async function apiSearch(page, keyword, dir = '/') {
    const token = await api.getToken(page);
    const seen = new Set();
    const out = [];
    const base = 'clienttype=0&app_id=250528&web=1&channel=chunlei';
    let pages = 0;
    let reachedLimit = false;
    for (let pageNo = 1; pageNo <= 20; pageNo += 1) {
      const url = '/api/search?' + base + '&bdstoken=' + encodeURIComponent(token) +
        '&key=' + encodeURIComponent(keyword) + '&dir=' + encodeURIComponent(dir) +
        '&recursion=1&page=' + pageNo + '&num=100&order=time&desc=1';
      let response;
      try { response = await api.requestJson(page, url); }
      catch (_) { return { errno: -1, reason: 'request-failed', list: out, pages, capped: false }; }
      const json = response && response.json;
      if (!json || typeof json !== 'object') return { errno: -1, reason: 'invalid-response', list: out, pages, capped: false };
      if (Number(json.errno) !== 0) return { errno: Number(json.errno), msg: json.show_msg || json.msg || '', list: out, pages, capped: false };
      pages += 1;
      const batch = Array.isArray(json.list) ? json.list : [];
      let fresh = 0;
      for (const item of batch) {
        if (!item || typeof item !== 'object') continue;
        // 同路径不同 fs_id 是相互冲突的实体，必须都保留给同名/歧义判定，不能互相覆盖。
        const key = indexItemKey(item);
        if (!key) { reachedLimit = true; continue; }
        if (seen.has(key)) continue;
        seen.add(key);
        const actualPath = String(item.path);
        out.push({
          name: String(item.server_filename || item.name || path.posix.basename(actualPath)),
          path: actualPath, size: item.size, fs_id: String(item.fs_id),
          isdir: !!item.isdir, server_mtime: item.server_mtime,
        });
        fresh += 1;
      }
      const more = core.hasMoreOf(json);
      // 重复页或空页只在服务端明确声明没有更多时才可信地结束。
      if (more === false) break;
      if (batch.length === 0 || fresh === 0) { reachedLimit = true; break; }
      if (pageNo === 20 && more !== false) reachedLimit = true;
    }
    return { errno: 0, list: out, pages, capped: reachedLimit || out.length >= 500 };
  };

  api.apiSearchMulti = async function apiSearchMulti(page, keywords, dir = '/') {
    const seen = new Set();
    const out = [];
    let pages = 0;
    let recalledRaw = 0;
    let capped = false;
    for (const keyword of keywords) {
      const part = await api.apiSearch(page, keyword, dir);
      if (Number(part.errno) !== 0) return part;
      pages += part.pages || 0;
      recalledRaw += (part.list || []).length;
      if (part.capped) capped = true;
      for (const item of part.list || []) {
        const key = indexItemKey(item);
        if (!key) { capped = true; continue; }
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    return { errno: 0, list: out, pages, recalledRaw, kwCount: keywords.length, capped };
  };

  api.searchIndex = async function searchIndex(page, keywordValue, opts = {}) {
    const keywords = parseKeywords(keywordValue);
    if (!keywords.length) return { ok: false, status: 'invalid-argument', reason: 'missing-keyword', files: [], total: 0 };
    const single = keywords.length === 1;
    let found;
    try { found = single ? await api.apiSearch(page, keywords[0], '/') : await api.apiSearchMulti(page, keywords, '/'); }
    catch (_) { found = null; }
    if (!found || Number(found.errno) !== 0) {
      return { ok: false, status: 'api-error', reason: 'search-api-error', errno: found && found.errno, files: [], total: 0, complete: false, scanComplete: false };
    }
    const all = Array.isArray(found.list) ? found.list : [];
    const exts = String(opts.ext || '').split(/[\s,，]+/).map((x) => x.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
    const extensions = {};
    for (const item of all) {
      const ext = path.posix.extname(String(item.name || '')).slice(1).toLowerCase() || '(none)';
      extensions[ext] = (extensions[ext] || 0) + 1;
    }
    const usePath = opts.pathMatch === true || opts.path === true;
    const files = all.filter((item) => {
      if (!item || item.isdir) return false;
      const haystack = String(usePath ? (item.path || '') : (item.name || '')).toLowerCase();
      if (!keywords.every((word) => haystack.includes(word.toLowerCase()))) return false;
      if (!exts.length) return true;
      return exts.includes(path.posix.extname(String(item.name || '')).slice(1).toLowerCase());
    });
    const capped = found.capped === true;
    return {
      ok: !capped, status: capped ? 'index-capped' : (files.length ? 'ok' : 'empty'),
      source: 'search-index', complete: false, scanComplete: false, authoritative: false,
      capped, total: files.length, files, extensions, recalled: all.length,
      recalledRaw: found.recalledRaw == null ? all.length : found.recalledRaw,
      pages: found.pages || 0, kwCount: keywords.length,
      nextAction: capped ? 'use_search_dir_for_complete_listing' : null,
    };
  };

  api.cookies = async function cookies(ctx) {
    if (!ctx || typeof ctx.cookies !== 'function') return [];
    return ctx.cookies();
  };

  api.checkSession = async function checkSession(page, ctx) {
    let cookies = [];
    try { cookies = await api.cookies(ctx); } catch (_) { cookies = []; }
    const hasLogin = (cookies || []).some((c) => c && c.name === 'BDUSS' && String(c.value || '').length > 0);
    if (!hasLogin) return { ok: false, status: 'logged-out', authenticated: false, reason: 'no-login-cookie' };
    let listing;
    try { listing = await api.apiList(page, '/', { num: 100, pageNo: 1 }); }
    catch (e) { return { ok: false, status: 'api-unavailable', authenticated: true, reason: 'request-failed' }; }
    if (!listing || listing.errno !== 0) {
      return { ok: false, status: 'api-unavailable', authenticated: true, reason: 'api-error', errno: listing && listing.errno };
    }
    if (!Array.isArray(listing.list)) {
      return { ok: false, status: 'api-unavailable', authenticated: true, reason: 'invalid-listing' };
    }
    const list = listing.list;
    const count = listing.count == null || listing.count === '' ? null : Number(listing.count);
    // 空数组本身不足证明空盘：至少要有明确结束标志或可信的总数为 0。
    const empty = list.length === 0 && (core.hasMoreOf(listing) === false || (Number.isFinite(count) && count === 0));
    if (list.length === 0 && !empty) {
      return { ok: false, status: 'authenticated-unverified', authenticated: true, reason: 'empty-list-unproven' };
    }
    return { ok: true, status: empty ? 'authenticated-empty' : 'authenticated', authenticated: true, empty, count: listing.count };
  };

  api.readUiState = async function readUiState(page, apiEvidence) {
    let frame = null;
    try { frame = page.mainFrame(); } catch (_) {}
    if (!frame) return null;
    let state = null;
    try {
      state = await frame.evaluate(() => {
        const hash = String(location.hash || '');
        const queryAt = hash.indexOf('?');
        const query = new URLSearchParams(queryAt >= 0 ? hash.slice(queryAt + 1) : '');
        const classTokens = (el) => String((el && el.className) || '').split(/\s+/).filter(Boolean);
        const hiddenBySelf = (node) => {
          if (!node || node.nodeType !== 1) return false;
          if (node.hidden === true) return true;
          if (typeof node.getAttribute === 'function') {
            if (node.getAttribute('hidden') != null) return true;
            if (String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return true;
          }
          const style = getComputedStyle(node);
          if (!style) return false;
          return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
            style.opacity === '0' || style.opacity === 0;
        };
        const visible = (el) => {
          if (!el) return false;
          for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
            if (hiddenBySelf(node)) return false;
          }
          const rect = el.getBoundingClientRect();
          return !!(rect && rect.width > 0 && rect.height > 0);
        };
        const insideSidebar = (el) => {
          for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
            if (/(^|\s)wp-s-aside-nav(\s|$)/.test(String(node.className || ''))) return true;
          }
          return false;
        };
        const names = [];
        const seen = new Set();
        for (const el of document.querySelectorAll('.wp-s-pan-list .wp-s-pan-table__body-row .wp-s-pan-list__file-name')) {
          if (!visible(el) || insideSidebar(el)) continue;
          const first = String(el.innerText || el.textContent || '').split(/\r?\n|[\u200b-\u200d\ufeff]/).map((x) => x.trim()).find(Boolean);
          if (first && !seen.has(first)) { seen.add(first); names.push(first); }
        }
        // 列表常驻容器本身带 s-pan-list-loading 类，它不是加载指示器；真正活动的遮罩、
        // skeleton、aria-busy 必须位于主内容/列表范围内且确实可见。
        let loading = false;
        const passiveListContainer = (el) => classTokens(el).includes('s-pan-list-loading');
        const considerLoading = (el) => {
          if (loading || !el || insideSidebar(el)) return;
          const ariaBusy = typeof el.getAttribute === 'function' && String(el.getAttribute('aria-busy') || '').toLowerCase() === 'true';
          const activeLoadingClass = !passiveListContainer(el) && /loading|skeleton|spinner/i.test(String(el.className || ''));
          if ((ariaBusy || activeLoadingClass) && visible(el)) loading = true;
        };
        const loadingSelectors = '[class*=loading],[class*=Loading],[class*=skeleton],[class*=Skeleton],[class*=spinner],[class*=Spinner]';
        const loadingScopes = Array.from(document.querySelectorAll('.wp-s-main, .wp-s-pan-list'));
        if (!loadingScopes.length && document.body) loadingScopes.push(document.body);
        for (const root of loadingScopes) {
          considerLoading(root);
          for (const el of root.querySelectorAll(loadingSelectors)) considerLoading(el);
        }
        for (const el of document.querySelectorAll('[aria-busy="true"]')) considerLoading(el);
        // 空态只认主表内的真实空态，侧栏 shortcut-empty 及其他无关 empty 类元素一律忽略。
        let emptyMarker = false;
        for (const root of document.querySelectorAll('.wp-s-pan-list .wp-s-pan-table__empty')) {
          if (emptyMarker || insideSidebar(root) || !visible(root)) continue;
          for (const inner of root.querySelectorAll('.wp-s-main__empty, .u-empty')) {
            if (!insideSidebar(inner) && visible(inner)) { emptyMarker = true; break; }
          }
        }
        const upload = document.querySelector('input[type=file][name=html5uploader]');
        return {
          href: location.href,
          hash,
          routeOk: /^#\/index(?:\?|$)/.test(hash),
          rawPath: query.get('path') || '',
          category: query.get('category') || '',
          names: Array.from(new Set(names)),
          loading,
          emptyMarker,
          hasUpload: !!upload,
        };
      });
    } catch (_) { return null; }
    if (!state) return null;
    let href = null;
    try { href = new URL(String(state.href || '')); } catch (_) {}
    const sourceOk = !!href && href.protocol === 'https:' && href.hostname === 'pan.baidu.com' && (href.port === '' || href.port === '443');
    const pathnameOk = sourceOk && href.pathname === '/disk/main';
    const routeOk = pathnameOk && state.routeOk === true;
    const categoryValue = String(state.category || '');
    const category = categoryNameFromValue(categoryValue);
    const categoryOk = !!category;
    const pathValue = validUiPath(state.rawPath);
    const pathOk = pathValue.ok;
    const names = Array.isArray(state.names) ? state.names.map(String) : [];
    const loading = state.loading === true;
    // 有行是正证据，但接口已确认空而 DOM 仍有行属于不一致；真正活动的 loading 仍阻断。
    // 空是负结论：必须等本分类 /api/categorylist 的 errno=0 响应（info 为空），不能把导航后的
    // 初始空态当空目录。all 根目录沿用原目录/上传就绪规则。
    const evidenceObserved = !!(apiEvidence && apiEvidence.observed === true);
    const evidenceNumber = evidenceObserved ? Number(apiEvidence.infoCount) : NaN;
    const apiInfoCount = evidenceObserved && Number.isFinite(evidenceNumber) && evidenceNumber >= 0
      ? Math.floor(evidenceNumber) : null;
    const apiObserved = apiInfoCount !== null;
    const apiEmpty = apiObserved && apiInfoCount === 0;
    const rowsConflict = category !== 'all' && apiEmpty && names.length > 0 && !loading;
    const listReady = names.length > 0 && !loading && !rowsConflict;
    const emptyReady = names.length === 0 && state.emptyMarker === true && !loading &&
      (category === 'all' || apiEmpty);
    const listSettled = listReady || emptyReady;
    const baseReady = sourceOk && pathnameOk && routeOk && categoryOk && (category !== 'all' || pathOk);
    const categoryReady = baseReady && (category === 'all' ? !loading : listSettled);
    const directoryReady = categoryReady && category === 'all';
    return {
      href: String(state.href || ''), hash: String(state.hash || ''),
      sourceOk, pathnameOk, routeOk, pathOk, categoryOk, category, categoryValue,
      listReady, emptyReady, listSettled,
      categoryReady, directoryReady,
      loading, emptyMarker: state.emptyMarker === true,
      path: pathValue.path, names, rows: names.length,
      apiObserved, apiInfoCount,
      listInconsistent: rowsConflict,
      ready: categoryReady,
      uploadReady: directoryReady && state.hasUpload === true,
    };
  };

  api.gotoRemoteDir = async function gotoRemoteDir(page, dir, opts = {}) {
    const target = core.normalizeRemoteDir(dir);
    const url = 'https://pan.baidu.com/disk/main#/index?category=all&path=' + encodeURIComponent(target);
    try { await reloadOrGoto(page, url, api); }
    catch (_) { return { ok: false, reason: 'nav-failed', target, path: null, ready: false, rows: 0 }; }
    const state = await api.waitFor(async () => {
      const state = await api.readUiState(page);
      return state && state.directoryReady && state.path === target && namesCompatible(state.names, opts.expectedNames) ? state : null;
    }, { timeoutMs: api.actionTimeoutMs });
    const finalState = state || await api.readUiState(page);
    if (!finalState) return { ok: false, reason: 'nav-not-ready', target, path: null, ready: false, rows: 0 };
    if (finalState.directoryReady && finalState.path === target && !namesCompatible(finalState.names, opts.expectedNames)) {
      return { ok: false, reason: 'nav-stale', target, path: target, ready: true, rows: finalState.rows || 0 };
    }
    if (finalState.directoryReady && finalState.path !== target) {
      return { ok: false, reason: 'nav-mismatch', target, path: finalState.path, ready: true, rows: finalState.rows || 0 };
    }
    if (!finalState.directoryReady || finalState.path !== target) {
      return { ok: false, reason: 'nav-not-ready', target, path: finalState.path || null, ready: false, rows: finalState.rows || 0 };
    }
    return { ok: true, target, path: finalState.path, ready: true, rows: finalState.rows || 0 };
  };

  api.gotoCategory = async function gotoCategory(page, category) {
    const mapped = categoryValueForName(category);
    if (!mapped.ok) return { ok: false, reason: mapped.reason, category: mapped.name };
    const cat = mapped.name;
    const url = 'https://pan.baidu.com/disk/main#/index?category=' + encodeURIComponent(mapped.value);
    const evidence = watchCategoryApi(page, mapped.value);
    try {
      try { await reloadOrGoto(page, url, api); }
      catch (_) { return { ok: false, reason: 'nav-failed', category: cat }; }
      let emptyStable = 0;
      const accepted = await api.waitFor(async () => {
        await evidence.settle();
        const snapshot = evidence.snapshot();
        const s = await api.readUiState(page, snapshot);
        if (!s) { emptyStable = 0; return null; }
        if (s.listInconsistent) { emptyStable = 0; return { kind: 'inconsistent', state: s }; }
        if (s.categoryOk && s.category !== cat) { emptyStable = 0; return null; }
        if (!s.categoryReady || s.category !== cat || !s.listSettled) { emptyStable = 0; return null; }
        if (s.listReady) return { kind: 'ready', state: s };
        if (s.emptyReady) {
          emptyStable += 1;
          if (emptyStable >= EMPTY_STABLE_POLLS) return { kind: 'ready', state: s };
          return null;
        }
        emptyStable = 0;
        return null;
      }, { timeoutMs: api.actionTimeoutMs });
      if (accepted) {
        if (accepted.kind === 'ready') return { ok: true, state: accepted.state };
        if (accepted.kind === 'inconsistent') return { ok: false, reason: 'nav-inconsistent', category: cat };
      }
      // 超时后区分“落到了别的分类”（如百度把 doc 重定向为 all）、接口与 DOM 证据冲突、
      // 以及仍未渲染出可信列表。
      await evidence.settle();
      const finalEvidence = evidence.snapshot();
      const finalState = await api.readUiState(page, finalEvidence);
      if (finalState && finalState.listInconsistent) {
        return { ok: false, reason: 'nav-inconsistent', category: cat };
      }
      if (finalState && finalState.categoryOk && finalState.category !== cat) {
        return { ok: false, reason: 'nav-mismatch', category: cat, actualCategory: finalState.category };
      }
      if (finalState && finalEvidence.observed && finalEvidence.infoCount > 0 && finalState.names.length === 0) {
        return { ok: false, reason: 'nav-inconsistent', category: cat };
      }
      return { ok: false, reason: 'nav-not-ready', category: cat };
    } finally {
      evidence.dispose();
    }
  };

  api.readListing = async function readListing(page) {
    const state = await api.readUiState(page);
    return state && state.categoryReady && Array.isArray(state.names) ? state.names : [];
  };

  api.listDirectory = async function listDirectory(page, ctx, category = 'all') {
    const mapped = categoryValueForName(category);
    if (!mapped.ok) {
      return { ok: false, status: mapped.reason, reason: mapped.reason, files: [], scanComplete: false };
    }
    const cat = mapped.name;
    const value = mapped.value;
    const session = await api.checkSession(page, ctx);
    if (!session.ok) return { ...session, ok: false, files: [], scanComplete: false };
    if (cat !== 'all') {
      const nav = await api.gotoCategory(page, cat);
      if (!nav.ok) {
        return {
          ok: false, status: nav.reason, reason: nav.reason, category: cat, categoryValue: value,
          files: [], scanComplete: false,
        };
      }
      // 必须复用 gotoCategory 已经匹配到当前分类的那次就绪快照，避免二次读取时页面
      // 已切到别的分类却仍把别的分类文件名当成本次列表返回。
      const snapshot = nav.state;
      if (!snapshot || snapshot.category !== cat || snapshot.categoryValue !== value ||
          snapshot.categoryReady !== true || snapshot.listSettled !== true || !Array.isArray(snapshot.names)) {
        const mismatch = !!(snapshot && snapshot.categoryOk && snapshot.category !== cat);
        const inconsistent = !!(snapshot && snapshot.listInconsistent);
        const reason = mismatch ? 'nav-mismatch' : (inconsistent ? 'nav-inconsistent' : 'nav-not-ready');
        return {
          ok: false, status: reason, reason, category: cat, categoryValue: value,
          files: [], scanComplete: false,
        };
      }
      const names = snapshot.names.map(String);
      return {
        ok: false,
        status: 'partial',
        reason: 'incomplete-listing',
        category: cat,
        categoryValue: value,
        empty: names.length === 0,
        total: names.length,
        files: names.map((name) => ({ name })),
        scanComplete: false,
        source: 'dom-category',
        warning: '分类页只读取了当前 DOM；不能当作完整清单或用于写入确认',
      };
    }
    const listing = await api.apiListAll(page, '/');
    if (!listing || listing.errno !== 0 || !listing.complete) {
      return { ok: false, status: 'incomplete-listing', reason: listing && listing.errno !== 0 ? 'api-error' : 'incomplete-listing', files: [], scanComplete: false };
    }
    const files = listing.files || [];
    return { ok: true, status: files.length ? 'ok' : 'empty', empty: files.length === 0, total: files.length, files, scanComplete: true, source: 'api-pages' };
  };

  // --- R3 downloads. The validator owns the only commit path; this layer never writes a final name directly. ---
  api.walkRemote = function serviceWalk(page, dir, recursive, walkOptions = {}) {
    return walkRemote(page, dir, recursive, {
      list: (directory) => api.apiListAll(page, directory),
      concurrency: 4,
      retries: 1,
      retryDelayMs: 100,
      sleep: api.sleep,
      ...walkOptions,
    });
  };

  api.performDownloadToFile = async function performDownloadToFile(ctx, page, meta, tmp, opts = {}) {
    const targetDir = core.parentDir(meta.path);
    const state = await api.readUiState(page);
    if (!state || !state.directoryReady || state.path !== targetDir ||
        !namesCompatible(state.names, opts.expectedNames)) {
      return { ok: false, reason: 'nav-mismatch' };
    }
    const rows = page.locator('[class*=file-name]');
    const index = await rows.evaluateAll((elements, wanted) => elements.findIndex((el) => {
      const first = String(el.innerText || el.textContent || '').split(/\r?\n|[\u200b-\u200d\ufeff]/).map((x) => x.trim()).find(Boolean);
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return first === wanted && rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden';
    }), meta.name);
    if (index < 0) return { ok: false, reason: 'download-row-not-found' };
    const row = rows.nth(index);
    await row.click({ button: 'right', timeout: api.actionTimeoutMs });
    const menu = page.locator('.wp-s-ctx-menu__item-text, .wp-s-ctx-menu__item').filter({ hasText: /^下载$/ });
    const menuReady = await api.waitFor(async () => ((await menu.count()) > 0 ? menu.first() : null), { timeoutMs: api.actionTimeoutMs });
    if (!menuReady) return { ok: false, reason: 'download-menu-not-found' };
    let onDownload;
    const downloadPromise = new Promise((resolve) => {
      onDownload = (download) => { page.removeListener('download', onDownload); resolve(download); };
      page.on('download', onDownload);
    });
    let download;
    try {
      await menuReady.click({ timeout: api.actionTimeoutMs });
      download = await Promise.race([downloadPromise, api.sleep(api.actionTimeoutMs).then(() => null)]);
    } finally {
      // 超时或点击异常时，本次操作拥有的监听器必须立即释放。
      page.removeListener('download', onDownload);
    }
    if (!download) return { ok: false, reason: 'download-event-timeout' };
    if (typeof download.failure === 'function') {
      // Playwright clears failure after saveAs; save errors are caught here as unknown, never promoted to success.
    }
    try { await download.saveAs(tmp); } catch (_) { return { ok: false, reason: 'save-failed' }; }
    return { ok: true, tmp };
  };

  api.downloadRow = async function downloadRow(ctx, page, meta, destDir, opts = {}) {
    if (!meta || meta.isdir) return { ok: false, reason: 'not-a-file' };
    const name = String(meta.name || '');
    if (!name || name === '.' || name === '..' || /[\\/\u0000]/.test(name)) return { ok: false, reason: 'unsafe-name' };
    const dest = path.join(destDir, name);
    if (fs.existsSync(dest)) return { ok: false, reason: 'destination-exists', dest };
    fs.mkdirSync(destDir, { recursive: true });
    const tmp = validator.makeTempPath(dest);
    let result;
    try {
      let downloaded;
      try { downloaded = await api.performDownloadToFile(ctx, page, meta, tmp, opts); }
      catch (e) { downloaded = { ok: false, reason: 'download-failed' }; }
      if (!downloaded || !downloaded.ok) {
        validator.removeOwnedTemp(tmp);
        result = { ok: false, reason: (downloaded && downloaded.reason) || 'download-failed', dest };
      } else {
        const committed = validator.commitDownloadedFile(tmp, dest, { name, size: meta.size });
        if (!committed.ok) validator.removeOwnedTemp(tmp);
        result = committed.ok ? { ok: true, dest, size: committed.size, kind: committed.kind } : { ok: false, reason: committed.reason || 'validation-failed', dest };
      }
    } finally {
      validator.removeOwnedTemp(tmp);
    }
    api.appendLedger('download-ledger.json', {
      at: api.now(), fs_id: meta.fs_id == null ? null : String(meta.fs_id), name, path: meta.path || null,
      expectedSize: meta.size == null ? null : meta.size, dest: result.ok ? result.dest : dest,
      status: result.ok ? 'done' : 'failed', reason: result.ok ? null : result.reason,
    });
    return result;
  };

  api.downloadFile = async function downloadFile(ctx, page, spec, destDir, opts = {}) {
    const resolved = await api.resolveTarget(page, spec || {});
    if (!resolved.ok) return { ...resolved, ok: false, done: 0, failed: 1 };
    const checked = await api.verifyTargetSnapshot(page, resolved.meta);
    if (!checked.ok) return { ok: false, reason: checked.reason, done: 0, failed: 1, target: resolved.meta.name };
    const meta = checked.meta;
    const expectedNames = Array.isArray(checked.names) ? checked.names : undefined;
    const nav = await api.gotoRemoteDir(page, core.parentDir(meta.path), { ...opts, expectedNames });
    if (!nav || !nav.ok || nav.path !== core.parentDir(meta.path) || !nav.ready) {
      return { ok: false, reason: (nav && nav.reason) || 'nav-mismatch', done: 0, failed: 1, total: 1, target: meta.name };
    }
    const result = await api.downloadRow(ctx, page, meta, destDir, { ...opts, expectedNames });
    return {
      ...result,
      ok: !!result.ok,
      status: result.ok ? 'ok' : 'failed',
      reason: result.ok ? null : result.reason,
      total: 1,
      done: result.ok ? 1 : 0,
      skipped: 0,
      failed: result.ok ? 0 : 1,
      target: meta.name,
      dest: result.ok ? result.dest : undefined,
    };
  };

  api.downloadDir = async function downloadDir(ctx, page, remoteDir, destDir, opts = {}) {
    const start = core.normalizeRemoteDir(remoteDir);
    const recursive = opts.recursive !== false;
    const scan = await api.walkRemote(page, start, recursive, {
      list: (directory) => api.apiListAll(page, directory),
      concurrency: opts.concurrency || 4,
      retries: opts.retries == null ? 1 : opts.retries,
      sleep: api.sleep,
    });
    if (!scan || scan.complete !== true) {
      return {
        ok: false, status: 'scan-incomplete', reason: 'scan-incomplete', scanComplete: false,
        total: 0, done: 0, skipped: 0, failed: 0, fails: [], errors: (scan && scan.errors) || [],
      };
    }
    const files = Array.isArray(scan.files) ? scan.files.slice() : [];
    const fails = [];
    let done = 0;
    let skipped = 0;
    let failed = 0;
    if (files.length === 0) {
      return { ok: true, status: 'empty', scanComplete: true, total: 0, done: 0, skipped: 0, failed: 0, fails: [], errors: scan.errors || [] };
    }
    fs.mkdirSync(destDir, { recursive: true });
    const groups = new Map();
    const expectedByDir = new Map();
    for (const item of scan.files.concat(Array.isArray(scan.dirs) ? scan.dirs : [])) {
      if (!item || !item.path) continue;
      const parent = core.parentDir(core.normalizeRemoteDir(item.path));
      if (!expectedByDir.has(parent)) expectedByDir.set(parent, new Set());
      expectedByDir.get(parent).add(String(item.name));
    }
    for (const meta of files) {
      if (!meta || meta.isdir) continue;
      const remotePath = core.normalizeRemoteDir(meta.path || core.joinRemote(start, meta.name));
      const rel = path.posix.relative(start, remotePath);
      const segs = rel.split('/');
      if (!rel || rel.startsWith('..') || path.posix.isAbsolute(rel) || segs.some((s) => !s || s === '.' || s === '..' || /[<>:"|?*\u0000-\u001f]/.test(s))) {
        failed += 1;
        fails.push({ name: meta.name || '', reason: 'unsafe-path' });
        continue;
      }
      const dir = core.parentDir(remotePath);
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push({ meta: { ...meta, path: remotePath }, rel });
    }
    for (const [dir, entries] of groups.entries()) {
      const expectedNames = Array.from(expectedByDir.get(dir) || []);
      const nav = await api.gotoRemoteDir(page, dir, { ...opts, expectedNames });
      if (!nav || !nav.ok || nav.ready !== true || core.normalizeRemoteDir(nav.path) !== dir) {
        for (const entry of entries) {
          failed += 1;
          fails.push({ name: entry.meta.name, path: dir, reason: (nav && nav.reason) || 'nav-mismatch' });
        }
        continue;
      }
      for (const entry of entries) {
        const meta = entry.meta;
        const localDir = path.join(destDir, path.dirname(entry.rel));
        if (opts.skipExisting && fs.existsSync(path.join(localDir, meta.name))) {
          skipped += 1;
          continue;
        }
        const row = await api.downloadRow(ctx, page, meta, localDir, { ...opts, expectedNames });
        if (row.ok) done += 1;
        else {
          failed += 1;
          fails.push({ name: meta.name, path: dir, reason: row.reason || 'failed' });
        }
      }
    }
    const total = files.filter((f) => f && !f.isdir).length;
    return {
      ok: failed === 0, status: failed === 0 ? 'ok' : 'partial', scanComplete: true,
      total, done, skipped, failed, fails, errors: scan.errors || [],
    };
  };

  // --- R5 uploads. A response is only evidence; a newly observed ID in the actual target directory is the gate. ---
  api.findUploadInput = async function findUploadInput(page) {
    const locator = page.locator('input[type=file][name=html5uploader]').first();
    return api.waitFor(async () => ((await locator.count()) > 0 ? locator : null), { timeoutMs: api.actionTimeoutMs });
  };

  api.createDir = async function createDir(page, remoteDir) {
    const token = await api.getToken(page);
    const body = 'path=' + encodeURIComponent(core.normalizeRemoteDir(remoteDir)) +
      '&isdir=1&block_list=' + encodeURIComponent('[]') + '&rtype=1';
    return api.requestJson(page, '/api/create?bdstoken=' + encodeURIComponent(token) +
      '&clienttype=0&app_id=250528&web=1&channel=chunlei', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
    });
  };

  api.ensureRemoteDir = async function ensureRemoteDir(page, remoteDir) {
    const norm = core.normalizeRemoteDir(remoteDir);
    if (norm === '/') return { ok: true, path: '/', created: false };
    const parts = norm.slice(1).split('/');
    let created = false;
    for (let i = 0; i < parts.length; i += 1) {
      const current = '/' + parts.slice(0, i + 1).join('/');
      const parent = core.parentDir(current);
      let listing = await api.apiListAll(page, parent);
      if (!listing || listing.errno !== 0 || !listing.complete) return { ok: false, reason: 'incomplete-listing' };
      let matches = (listing.files || []).filter((f) => f.name === parts[i]);
      if (matches.some((f) => !f.isdir)) return { ok: false, reason: 'name-is-file', path: current };
      if (matches.length > 1) return { ok: false, reason: 'ambiguous-existing-dir', path: current };
      if (!matches.length) {
        let response;
        try { response = await api.createDir(page, current); }
        catch (_) { response = null; }
        if (!response || !response.json || response.json.errno !== 0) {
          return { ok: false, reason: 'create-dir-failed', path: current };
        }
        created = true;
        listing = await api.apiListAll(page, parent);
        if (!listing || listing.errno !== 0 || !listing.complete) return { ok: false, reason: 'incomplete-listing', path: current };
        matches = (listing.files || []).filter((f) => f.name === parts[i]);
      }
      if (matches.length !== 1 || !matches[0].isdir) {
        return { ok: false, reason: matches.length > 1 ? 'ambiguous-existing-dir' : 'creation-unverified', path: current };
      }
      const actual = core.joinRemote(parent, matches[0].name);
      if (actual !== current) return { ok: false, reason: 'directory-mismatch', path: actual };
    }
    return { ok: true, path: norm, created };
  };

  api.uploadFile = async function uploadFile(ctx, page, localPath, remoteDir, force = false, opts = {}) {
    const dir = core.normalizeRemoteDir(remoteDir);
    const local = path.resolve(String(localPath || ''));
    let stat;
    try { stat = fs.statSync(local); } catch (_) { return { ok: false, status: 'failed', reason: 'local-file-not-found' }; }
    const name = path.basename(local);
    const finish = (result) => {
      const entry = {
        at: api.now(), localPath: local, remoteDir: dir, name, size: stat.size,
        ok: !!result.ok, status: result.status || (result.ok ? 'verified' : 'failed'), reason: result.reason || null,
        existingId: result.existingId == null ? null : String(result.existingId),
        newId: result.newId == null ? null : String(result.newId), actualDir: result.actualDir || dir,
      };
      api.appendLedger('upload-ledger.json', entry);
      return result;
    };
    if (!stat.isFile()) return finish({ ok: false, status: 'failed', reason: 'not-a-file' });
    let listing;
    try { listing = await api.apiListAll(page, dir); }
    catch (_) { listing = null; }
    if (!listing || listing.errno !== 0 || !listing.complete) {
      return finish({ ok: false, status: 'blocked', reason: 'incomplete-listing', actualDir: dir });
    }
    const before = Array.isArray(listing.files) ? listing.files : [];
    const oldSameName = before.filter((f) => f.name === name);
    const existingId = oldSameName.length === 1 && oldSameName[0].fs_id != null ? String(oldSameName[0].fs_id) : null;
    if (oldSameName.length) {
      if (oldSameName.some((f) => f.isdir)) {
        return finish({ ok: false, status: 'failed', reason: 'name-is-directory', existingId });
      }
      if (!force) {
        const conflictKind = oldSameName.length === 1
          ? (Number(oldSameName[0].size) === stat.size ? 'same-size' : 'different-size')
          : 'ambiguous';
        return finish({
          ok: false, status: 'skipped', reason: 'conflict', conflictKind, existingId,
          existingSize: oldSameName.length === 1 ? oldSameName[0].size : null, expectedSize: stat.size,
        });
      }
      if (oldSameName.length > 1) return finish({ ok: false, status: 'blocked', reason: 'ambiguous-existing-name', existingId });
    }
    const beforeIds = new Set(before.map((f) => String(f.fs_id)));
    const beforeNames = before.map((f) => String(f.name));
    let nav;
    try { nav = await api.gotoRemoteDir(page, dir, { ...opts, expectedNames: beforeNames }); }
    catch (_) { nav = null; }
    if (!nav || nav.ok !== true || core.normalizeRemoteDir(nav.path) !== dir || nav.ready !== true) {
      return finish({
        ok: false, status: 'blocked', reason: (nav && nav.reason) || 'nav-mismatch',
        existingId, actualDir: (nav && nav.path) || dir,
      });
    }
    const view = await api.readUiState(page);
    if (!view || view.directoryReady !== true || view.path !== dir || view.uploadReady !== true ||
        !namesCompatible(view.names, beforeNames)) {
      return finish({
        ok: false, status: 'blocked', reason: 'upload-view-not-ready',
        existingId, actualDir: (view && view.path) || dir,
      });
    }
    const input = await api.findUploadInput(page);
    if (!input) return finish({ ok: false, status: 'blocked', reason: 'upload-input-not-found', existingId, actualDir: dir });
    let submitError = false;
    try { await input.setInputFiles(local); } catch (_) { submitError = true; }
    const deadline = api.now() + Math.max(0, Number(opts.timeoutMs == null ? api.uploadTimeoutMs : opts.timeoutMs));
    let snapshot = null;
    let sawComplete = false;
    for (;;) {
      let after;
      try { after = await api.apiListAll(page, dir); } catch (_) { after = null; }
      if (after && after.errno === 0 && after.complete) {
        sawComplete = true;
        snapshot = Array.isArray(after.files) ? after.files : [];
        const fresh = snapshot.filter((f) => f.fs_id != null && !beforeIds.has(String(f.fs_id)));
        const exact = fresh.filter((f) => !f.isdir && f.name === name);
        if (exact.length > 1) {
          return finish({ ok: false, status: 'unknown', reason: 'ambiguous-new-id', existingId, actualDir: dir });
        }
        if (exact.length === 1 && Number(exact[0].size) === stat.size) {
          return finish({
            ok: true, status: 'verified', newId: String(exact[0].fs_id), existingId,
            actualDir: dir, target: dir + '/' + name, localPath: local, name, size: stat.size,
          });
        }
      }
      if (api.now() >= deadline) break;
      await api.sleep(api.pollMs);
    }
    if (submitError) return finish({ ok: false, status: 'unknown', reason: 'submit-failed', existingId, actualDir: dir });
    if (!sawComplete || snapshot == null) {
      return finish({ ok: false, status: 'unknown', reason: 'verification-incomplete', existingId, actualDir: dir });
    }
    const fresh = snapshot.filter((f) => f.fs_id != null && !beforeIds.has(String(f.fs_id)));
    const exactNew = fresh.filter((f) => !f.isdir && f.name === name);
    if (exactNew.length > 1) return finish({ ok: false, status: 'unknown', reason: 'ambiguous-new-id', existingId, actualDir: dir });
    if (exactNew.length === 1) {
      return finish({
        ok: false, status: 'unverified', reason: 'size-mismatch', existingId, actualDir: dir,
        observedId: String(exactNew[0].fs_id), observedSize: exactNew[0].size, expectedSize: stat.size,
      });
    }
    const renamed = fresh.find((f) => !f.isdir && f.name !== name);
    if (renamed) {
      return finish({
        ok: false, status: 'unverified', reason: 'renamed', existingId, actualDir: dir,
        observedId: String(renamed.fs_id), observedName: renamed.name,
      });
    }
    return finish({ ok: false, status: 'unknown', reason: 'verification-timeout', existingId, actualDir: dir });
  };

  api.uploadDir = async function uploadDir(ctx, page, localDir, remoteRoot, force = false, opts = {}) {
    const base = path.resolve(String(localDir || ''));
    const target = core.normalizeRemoteDir(remoteRoot);
    let rootStat;
    try { rootStat = fs.statSync(base); } catch (_) { return { ok: false, status: 'failed', reason: 'local-dir-not-found', total: 0, done: 0, skipped: 0, failed: 1, unknown: 0 }; }
    if (!rootStat.isDirectory()) return { ok: false, status: 'failed', reason: 'not-a-directory', total: 0, done: 0, skipped: 0, failed: 1, unknown: 0 };
    let preflight;
    try { preflight = await api.apiListAll(page, target); } catch (_) { preflight = null; }
    const targetMissing = !!preflight && preflight.errno === -9;
    if ((!preflight || preflight.errno !== 0 || !preflight.complete) && !targetMissing) {
      return { ok: false, status: 'blocked', reason: 'incomplete-listing', total: 0, done: 0, skipped: 0, failed: 0, unknown: 0 };
    }
    const files = [];
    const dirs = [];
    const walkLocal = (absolute, relative) => {
      for (const name of fs.readdirSync(absolute).sort()) {
        const full = path.join(absolute, name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) {
          files.push({ local: full, rel: path.posix.join(relative, name), invalid: true });
        } else if (st.isDirectory()) {
          const rel = path.posix.join(relative, name);
          dirs.push({ local: full, rel });
          walkLocal(full, rel);
        } else if (st.isFile()) {
          files.push({ local: full, rel: path.posix.join(relative, name), invalid: false });
        }
      }
    };
    walkLocal(base, '');
    const setupFailures = [];
    let boot;
    if (targetMissing) {
      // 目录不存在(errno -9)不是列表故障：只在这里创建并核验根目录，再重新完整列举后才允许上传。
      boot = await api.ensureRemoteDir(page, target);
      if (!boot || !boot.ok || core.normalizeRemoteDir(boot.path) !== target) {
        return { ok: false, status: 'blocked', reason: (boot && boot.reason) || 'directory-unverified', total: files.length, done: 0, skipped: 0, failed: files.length, unknown: 0 };
      }
      try { preflight = await api.apiListAll(page, target); } catch (_) { preflight = null; }
      if (!preflight || preflight.errno !== 0 || !preflight.complete) {
        return { ok: false, status: 'blocked', reason: 'incomplete-listing', total: files.length, done: 0, skipped: 0, failed: files.length, unknown: 0 };
      }
    } else {
      boot = await api.ensureRemoteDir(page, target);
    }
    if (!boot || !boot.ok || core.normalizeRemoteDir(boot.path) !== target) {
      return { ok: false, status: 'blocked', reason: (boot && boot.reason) || 'directory-unverified', total: files.length, done: 0, skipped: 0, failed: files.length, unknown: 0 };
    }
    for (const d of dirs.sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel))) {
      const remote = core.joinRemote(target, d.rel);
      const made = await api.ensureRemoteDir(page, remote);
      if (!made || !made.ok) setupFailures.push({ path: d.rel, reason: (made && made.reason) || 'directory-unverified' });
    }
    const result = { total: files.length, done: 0, skipped: 0, failed: 0, unknown: 0, fails: [] };
    for (const f of files) {
      if (setupFailures.some((x) => f.rel === x.path || f.rel.startsWith(x.path + '/'))) {
        result.failed += 1;
        result.fails.push({ file: f.rel, reason: 'remote-dir-unverified' });
        continue;
      }
      if (f.invalid) {
        result.failed += 1;
        result.fails.push({ file: f.rel, reason: 'symlink-not-followed' });
        continue;
      }
      const remoteDir = path.posix.dirname(f.rel) === '.' ? target : core.joinRemote(target, path.posix.dirname(f.rel));
      const one = await api.uploadFile(ctx, page, f.local, remoteDir, force, opts);
      if (one.ok) result.done += 1;
      else if (one.status === 'skipped') result.skipped += 1;
      else if (one.status === 'unknown' || one.status === 'unverified') {
        result.unknown += 1;
        result.fails.push({ file: f.rel, reason: one.reason || one.status, status: one.status });
      } else {
        result.failed += 1;
        result.fails.push({ file: f.rel, reason: one.reason || one.status, status: one.status });
      }
    }
    if (setupFailures.length) {
      // 文件失败已在逐文件循环计数；目录级问题单列，空目录失败也不会被丢掉。
      result.setupFailures = setupFailures;
      result.fails.push(...setupFailures.map((x) => ({ file: x.path, reason: x.reason, scope: 'directory' })));
    }
    const ok = result.failed === 0 && result.unknown === 0 && setupFailures.length === 0;
    return { ...result, ok, status: ok ? 'ok' : 'partial' };
  };

  // --- R6 share-record classification and cancellations. ---
  api.sharePage = async function sharePage(page, pageNo, num) {
    const token = await api.getToken(page);
    const url = '/share/record?web=1&app_id=250528&page=' + pageNo + '&num=' + num +
      '&order=ctime&desc=1&is_batch=1&bdstoken=' + encodeURIComponent(token);
    const r = await api.requestJson(page, url);
    return r.json || { errno: -1, reason: 'invalid-response' };
  };

  api.fetchShares = async function fetchShares(page) {
    let serverTime = null;
    const collected = await core.collectSharePages(async (pageNo, num) => {
      const j = await api.sharePage(page, pageNo, num);
      if (j && Number.isFinite(Number(j.servertime))) serverTime = Number(j.servertime);
      else if (j && Number.isFinite(Number(j.serverTime))) serverTime = Number(j.serverTime);
      return j;
    }, { maxPages: 20 });
    if (serverTime != null) api.serverNowMs = serverTime;
    const list = Array.isArray(collected.list) ? collected.list : [];
    return { ...collected, list, serverTime: serverTime == null ? api.serverNowMs : serverTime };
  };

  api.expState = function expState(item) {
    const unknown = (reason) => ({ kind: 'unknown', reason });
    if (!item || typeof item !== 'object') return unknown('invalid-record');
    if (core.shareKey(item) == null) return unknown('missing-share-id');
    if (typeof item.status !== 'number' || !Number.isFinite(item.status)) return unknown('missing-status');
    if (typeof item.expiredType !== 'number' || !Number.isFinite(item.expiredType)) return unknown('missing-expired-type');
    if (!Object.prototype.hasOwnProperty.call(item, 'lastExpireTime') || typeof item.lastExpireTime !== 'number' || !Number.isFinite(item.lastExpireTime)) {
      return unknown('missing-last-expire-time');
    }
    if (typeof item.typicalPath !== 'string' || !item.typicalPath.trim()) return unknown('missing-typical-path');
    if (item.status !== 0) return { kind: 'dead', reason: 'status-nonzero' };
    if (item.expiredType === -1 || item.typicalPath === '分享已过期') return { kind: 'expired', reason: 'expired-type-or-path' };
    if (item.expiredType !== 0) return unknown('invalid-expired-type');
    if (!item.typicalPath.startsWith('/')) return { kind: 'dead', reason: 'source-unavailable' };
    if (item.lastExpireTime === 0) return { kind: 'forever' };
    if (item.lastExpireTime < 0) return unknown('invalid-last-expire-time');
    const now = api.serverNowMs == null ? api.now() : api.serverNowMs;
    const left = item.lastExpireTime * 1000 - now;
    if (left <= 0) return { kind: 'expired', reason: 'last-expire-time', daysLeft: Math.floor(left / 86400000) };
    return { kind: 'active', daysLeft: Math.floor(left / 86400000), expiresAt: item.lastExpireTime * 1000 };
  };

  api.listShares = async function listShares(page, opts = {}) {
    let fetched;
    try { fetched = await api.fetchShares(page); } catch (_) { fetched = null; }
    if (!fetched || fetched.errno !== 0 || fetched.complete !== true || !Array.isArray(fetched.list)) {
      return { ok: false, status: 'blocked', reason: 'incomplete-listing', items: [], count: 0 };
    }
    let items = fetched.list.map((item) => {
      const state = api.expState(item);
      return {
        shareId: core.shareKey(item),
        path: typeof item.typicalPath === 'string' ? item.typicalPath : null,
        shareName: typeof item.typicalPath === 'string' ? path.posix.basename(item.typicalPath) : null,
        kind: state.kind,
        daysLeft: state.daysLeft == null ? null : state.daysLeft,
        status: typeof item.status === 'number' ? item.status : null,
        expiredType: typeof item.expiredType === 'number' ? item.expiredType : null,
        lastExpireTime: typeof item.lastExpireTime === 'number' ? item.lastExpireTime : null,
        reason: state.reason || null,
      };
    });
    if (opts.invalid === true) items = items.filter((x) => x.kind === 'expired' || x.kind === 'dead');
    if (opts.expiring != null) {
      const days = Number(opts.expiring);
      if (!Number.isFinite(days) || days < 0) return { ok: false, status: 'invalid-argument', reason: 'invalid-expiring', items: [], count: 0 };
      items = items.filter((x) => x.kind === 'active' && x.daysLeft != null && x.daysLeft <= days);
    }
    const totalMatched = items.length;
    if (opts.limit != null) {
      const limit = Number(opts.limit);
      if (!Number.isInteger(limit) || limit < 1) return { ok: false, status: 'invalid-argument', reason: 'invalid-limit', items: [], count: 0 };
      items = items.slice(0, limit);
    }
    const file = api.writeJson('shares.json', {
      at: api.now(), source: 'share-record', count: items.length, totalMatched, limited: items.length < totalMatched, items,
    });
    api.log('分享记录：显示 ' + items.length + ' 条，匹配 ' + totalMatched + ' 条（已脱敏）');
    return {
      ok: true, status: 'ok', source: 'share-record', complete: true, count: items.length, totalMatched,
      limited: items.length < totalMatched,
      items, file, serverTime: fetched.serverTime == null ? null : fetched.serverTime,
    };
  };

  function cancelFingerprint(item) {
    const state = api.expState(item);
    return {
      shareId: core.shareKey(item),
      status: typeof item.status === 'number' ? item.status : null,
      expiredType: typeof item.expiredType === 'number' ? item.expiredType : null,
      lastExpireTime: typeof item.lastExpireTime === 'number' ? item.lastExpireTime : null,
      pathDigest: sha256(typeof item.typicalPath === 'string' ? item.typicalPath : ''),
      linkDigest: sha256(item.shortlink || item.link || ''),
      kind: state.kind,
    };
  }

  api.buildCancelPreview = async function buildCancelPreview(page, ids, opts = {}) {
    let fetched;
    try { fetched = await api.fetchShares(page); } catch (_) { fetched = null; }
    if (!fetched || fetched.errno !== 0 || fetched.complete !== true || !Array.isArray(fetched.list)) {
      return { ok: false, reason: 'incomplete-listing' };
    }
    const rawList = fetched.list;
    let sources = [];
    let scope;
    let mode;
    if (opts.expired === true) {
      mode = 'expired';
      scope = ['condition:expired'];
      sources = rawList.filter((item) => {
        const kind = api.expState(item).kind;
        return kind === 'expired' || kind === 'dead';
      });
    } else {
      mode = 'ids';
      const list = Array.isArray(ids) ? ids : (ids == null ? [] : [ids]);
      const wanted = Array.from(new Set(list.map((x) => String(x || '').trim()).filter(Boolean)));
      if (!wanted.length) return { ok: false, reason: 'missing-share-ids' };
      for (const id of wanted) {
        const matches = rawList.filter((item) => core.shareKey(item) === id);
        if (!matches.length) return { ok: false, reason: 'target-not-in-snapshot', missingId: id };
        if (matches.length > 1) return { ok: false, reason: 'ambiguous-share-id', shareId: id };
        sources.push(matches[0]);
      }
      scope = ['share-ids', ...wanted.slice().sort()];
    }
    sources.sort((a, b) => String(core.shareKey(a)).localeCompare(String(core.shareKey(b))));
    if (!sources.length) return { ok: false, reason: 'none-found', mode, scope };
    const targets = [];
    const fingerprints = [];
    for (const item of sources) {
      const state = api.expState(item);
      targets.push({
        shareId: core.shareKey(item),
        path: typeof item.typicalPath === 'string' ? item.typicalPath : null,
        state: state.kind,
        daysLeft: state.daysLeft == null ? null : state.daysLeft,
      });
      fingerprints.push(cancelFingerprint(item));
    }
    return { ok: true, complete: true, mode, scope, targets, fingerprints, sources, rawList };
  };

  function findConfirmedPlan(planId, command, scope, targets) {
    if (planId) {
      const plan = api.plans.get(String(planId));
      if (!plan) return { ok: false, reason: 'plan-mismatch' };
      if (plan.command !== command || !sameJson(plan.scope, scope)) return { ok: false, reason: 'plan-mismatch' };
      if (plan.usedAt != null) return { ok: false, reason: 'plan-used' };
      if (plan.supersededAt != null) return { ok: false, reason: 'plan-superseded' };
      if (api.now() > plan.expiresAt) return { ok: false, reason: 'plan-expired' };
      if (!sameJson(plan.targets, targets)) return { ok: false, reason: 'plan-stale' };
      return { ok: true, plan };
    }
    // 确认必须显式引用本次预览令牌。不得借用最近一次同范围计划：用户看到的
    // 预览可能已过期、被源变化影响，或根本是另一条命令刚刚生成的。
    return { ok: false, reason: 'plan-required' };
  }

  api.cancelShareIds = async function cancelShareIds(page, ids) {
    const token = await api.getToken(page);
    const body = 'shareid_list=[' + ids.map(String).join(',') + ']';
    return api.requestJson(page, '/share/cancel?clienttype=0&app_id=250528&web=1&channel=chunlei&bdstoken=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
    });
  };

  api.launchAnonymousBrowser = async function launchAnonymousBrowser() {
    const { chromium } = require('./pw.cjs');
    return chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  };

  api.probeShareInAnon = function probeShareInAnon(browser, link, code, opts = {}) {
    return shareVerify.probeShareIn(browser, link, code, opts);
  };

  api.checkShareDead = async function checkShareDead(link) {
    if (!link) return { dead: false, kind: 'no-link', reason: 'no-share-link' };
    let browser = null;
    try {
      browser = await api.launchAnonymousBrowser();
      const probe = await api.probeShareInAnon(browser, link, '', {
        wantName: '', screenshot: false, timeoutMs: api.shareProbeTimeoutMs,
      });
      return { dead: !!probe && probe.kind === 'dead', kind: probe && probe.kind ? probe.kind : 'unknown', reason: probe && probe.reason ? probe.reason : null };
    } catch (_) {
      return { dead: false, kind: 'probe-failed', reason: 'probe-failed' };
    } finally {
      if (browser) { try { await browser.close(); } catch (_) {} }
    }
  };

  api.cancelShares = async function cancelShares(page, ids, opts = {}) {
    const command = 'share-cancel';
    const fresh = await api.buildCancelPreview(page, ids, opts);
    if (!fresh.ok) {
      const none = fresh.reason === 'none-found';
      return {
        ok: false, status: none ? 'none-found' : 'blocked', reason: fresh.reason,
        planned: 0, targets: fresh.targets || [], scope: fresh.scope || null, submitted: false,
      };
    }
    const issue = (reason) => {
      const plan = api.plans.issue({
        command, scope: fresh.scope, targets: fresh.fingerprints,
        meta: { mode: fresh.mode, targetCount: fresh.targets.length },
      }, api.planTtlMs);
      return {
        ok: false, status: 'need-confirm', reason, planned: fresh.targets.length,
        planId: plan.id, expiresAt: plan.expiresAt, scope: fresh.scope, mode: fresh.mode,
        targets: fresh.targets, scanComplete: true, submitted: false,
      };
    };
    if (opts.yes !== true) return issue('need-confirm');
    const found = findConfirmedPlan(opts.planId, command, fresh.scope, fresh.fingerprints);
    if (!found.ok) return issue(found.reason);
    const consumed = api.plans.consume(found.plan.id, api.now());
    if (!consumed || consumed.ok !== true) return issue('plan-' + ((consumed && consumed.reason) || 'unavailable'));
    const targetIds = fresh.targets.map((x) => String(x.shareId));
    let rawResponse = null;
    let requestThrew = false;
    try { rawResponse = await api.cancelShareIds(page, targetIds); }
    catch (_) { requestThrew = true; }
    let responseStatus = 'unknown';
    if (!requestThrew && rawResponse) {
      let parsed = null;
      try { parsed = JSON.parse(rawResponse.text); } catch (_) {}
      if (parsed && parsed.errno === 0) responseStatus = 'accepted';
      else if (parsed && typeof parsed.errno === 'number') responseStatus = 'rejected';
      else responseStatus = 'unknown';
    }
    let after;
    try { after = await api.fetchShares(page); } catch (_) { after = null; }
    const listVerified = !!after && after.errno === 0 && after.complete === true && Array.isArray(after.list);
    let stillPresent = [];
    if (listVerified) {
      const remaining = new Set(after.list.map((x) => core.shareKey(x)));
      stillPresent = targetIds.filter((id) => remaining.has(id));
    }
    const baseResult = {
      ok: false, status: 'submitted-unverified', submitted: true, planned: fresh.targets.length,
      cancelled: 0, scope: fresh.scope, mode: fresh.mode, targets: fresh.targets,
      accepted: responseStatus === 'accepted', responseStatus, listVerified, stillPresent,
      planId: found.plan.id,
    };
    if (!listVerified) {
      return { ...baseResult, reason: 'verification-list-incomplete', listVerified: false, linkDead: false };
    }
    if (stillPresent.length) {
      return { ...baseResult, reason: 'still-present', listVerified: true, linkDead: false };
    }
    const firstSource = fresh.sources[0] || {};
    const link = firstSource.shortlink || firstSource.link || '';
    let linkCheck = { dead: false, kind: 'no-link', reason: 'no-share-link' };
    if (link) {
      try { linkCheck = await api.checkShareDead(link); } catch (_) { linkCheck = { dead: false, kind: 'probe-failed', reason: 'probe-failed' }; }
    }
    const linkDead = !!(linkCheck && linkCheck.dead === true);
    const summary = {
      at: api.now(), mode: fresh.mode, scope: fresh.scope, targets: fresh.targets,
      cancelled: targetIds, responseStatus, listVerified: true, stillPresent: [],
      linkDead, linkKind: linkCheck && linkCheck.kind ? linkCheck.kind : 'unknown', planId: found.plan.id,
    };
    api.writeJson('share-cancel.json', summary);
    if (!linkDead) {
      return {
        ...baseResult, status: 'submitted-unverified', reason: 'link-check-not-dead',
        listVerified: true, linkDead: false, linkKind: linkCheck && linkCheck.kind ? linkCheck.kind : 'unknown',
      };
    }
    return {
      ...baseResult, ok: true, status: 'verified', reason: null, cancelled: fresh.targets.length,
      removed: targetIds, listVerified: true, linkDead: true,
      linkKind: linkCheck.kind || 'dead', summaryFile: path.join(root, 'share-cancel.json'),
    };
  };

  // --- R4 share creation and independent anonymous verification. ---
  function normalizeSharePeriod(value) {
    const s = value == null || value === '' ? '7' : String(value);
    return ['1', '7', '30', '365', '0'].includes(s) ? s : null;
  }

  function makeSharePassword(value) {
    if (value == null || value === '') return crypto.randomBytes(6).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).padEnd(4, '7');
    const pwd = String(value);
    return /^[A-Za-z0-9]{4}$/.test(pwd) ? pwd : null;
  }

  function shareLedgerPut(attempt) {
    let ledger = [];
    try { ledger = JSON.parse(fs.readFileSync(path.join(root, 'share-ledger.json'), 'utf8')); } catch (_) {}
    if (!Array.isArray(ledger)) ledger = [];
    const index = ledger.findIndex((x) => x && x.attemptId === attempt.attemptId);
    const copy = { ...attempt };
    if (index >= 0) ledger[index] = copy; else ledger.push(copy);
    api.writeJson('share-ledger.json', ledger);
  }

  function sanitizedAttempt(attempt) {
    return {
      attemptId: attempt.attemptId, fsid: attempt.fsid, name: attempt.name, path: attempt.path,
      size: attempt.size, status: attempt.status, created: !!attempt.created, verified: !!attempt.verified,
      reason: attempt.reason || null, shareId: attempt.shareId || null,
    };
  }

  function shareMd(items) {
    const lines = [
      '# 百度网盘分享清单', '',
      '> 仅列入本次创建且经匿名错码反证、正确提取码正向核验通过的条目。', '',
      '| 文件 | 链接 | 提取码 | 有效期 |', '|---|---|---|---|',
    ];
    for (const item of items) {
      const name = String(item.name || '').replace(/\|/g, '\\|').replace(/[\r\n]/g, ' ');
      const link = String(item.link || '').replace(/\|/g, '%7C').replace(/[\r\n]/g, '');
      const pwd = String(item.pwd || '').replace(/\|/g, '\\|').replace(/[\r\n]/g, '');
      lines.push('| ' + name + ' | ' + link + ' | ' + pwd + ' | ' + String(item.period || '') + ' |');
    }
    lines.push('');
    return lines.join('\n');
  }

  function writeVerifiedShareList(items, context) {
    const verifiedItems = items.filter((x) => x && x.verified === true);
    const payload = { at: api.now(), ...context, itemCount: verifiedItems.length, items: verifiedItems };
    api.writeJson('share-list.json', payload);
    fs.writeFileSync(path.join(root, 'share-list.md'), shareMd(verifiedItems), 'utf8');
    return { json: path.join(root, 'share-list.json'), markdown: path.join(root, 'share-list.md'), verifiedItems };
  }

  api.verifyItemsWithBrowser = async function verifyItemsWithBrowser(browser, items, opts = {}) {
    const candidates = Array.isArray(items) ? items.filter((x) => x && x.created === true && x.link && x.pwd) : [];
    if (!candidates.length) return { negOk: null, items: [], byId: {} };
    const negative = await api.probeShareInAnon(browser, candidates[0].link, shareVerify.chooseDifferentCode(candidates[0].pwd), {
      wantName: candidates[0].name || '', screenshot: false, timeoutMs: api.shareProbeTimeoutMs,
    });
    const negOk = !!negative && negative.kind === 'rejected';
    const byId = {};
    for (const item of candidates) {
      if (!negOk) {
        byId[item.attemptId] = {
          ...item, ok: false, status: 'unverified', verified: false,
          reason: 'negative-control-failed', negativeKind: negative && negative.kind ? negative.kind : 'unknown',
        };
        continue;
      }
      let positive;
      try {
        positive = await api.probeShareInAnon(browser, item.link, item.pwd, {
          wantName: item.name || '', screenshot: false, timeoutMs: api.shareProbeTimeoutMs,
        });
      } catch (_) {
        positive = { kind: 'probe-failed' };
      }
      const ok = !!positive && positive.kind === 'verified';
      byId[item.attemptId] = {
        ...item, ok, status: ok ? 'verified' : 'unverified', verified: ok,
        reason: ok ? null : ('probe-' + ((positive && positive.kind) || 'failed')),
        negativeKind: 'rejected', positiveKind: positive && positive.kind ? positive.kind : 'unknown',
      };
    }
    return { negOk, items: Object.values(byId), byId };
  };

  api.verifyCreatedShares = async function verifyCreatedShares(attempts, opts = {}) {
    let browser = null;
    let verification = { negOk: null, byId: {} };
    const candidates = attempts.filter((x) => x && x.created === true);
    if (candidates.length) {
      try {
        browser = await api.launchAnonymousBrowser();
        verification = await api.verifyItemsWithBrowser(browser, candidates, opts);
      } catch (error) {
        verification = { negOk: false, byId: {}, error };
      } finally {
        if (browser) { try { await browser.close(); } catch (_) {} }
      }
    }
    const merged = attempts.map((attempt) => {
      if (!attempt || attempt.created !== true) return attempt;
      const verifiedAttempt = verification.byId && verification.byId[attempt.attemptId];
      const final = verifiedAttempt || {
        ...attempt, ok: false, status: 'unverified', verified: false, reason: 'probe-failed',
      };
      shareLedgerPut(final);
      return final;
    });
    return {
      negOk: verification.negOk, attempts: merged,
      verifiedItems: merged.filter((x) => x && x.verified === true), error: verification.error || null,
    };
  };

  async function findPossibleShare(page, before, meta, fsid) {
    let after;
    try { after = await api.fetchShares(page); } catch (_) { return null; }
    if (!after || after.errno !== 0 || after.complete !== true || !Array.isArray(after.list)) return null;
    const beforeIds = new Set((before && Array.isArray(before.list) ? before.list : []).map((x) => core.shareKey(x)));
    const newRecords = after.list.filter((x) => !beforeIds.has(core.shareKey(x)));
    const byPath = newRecords.filter((x) => x && meta.path && x.typicalPath === meta.path);
    const direct = newRecords.filter((x) => x && String(x.fsid == null ? x.fs_id == null ? '' : x.fs_id : x.fsid) === String(fsid));
    const matches = byPath.length ? byPath : direct;
    if (matches.length !== 1) return null;
    const match = matches[0];
    const link = [match.link, match.shortlink, match.shortUrl].find((x) => typeof x === 'string' && /^https?:\/\//.test(x)) || null;
    return {
      possibleShareId: core.shareKey(match), possiblePath: match.typicalPath || null,
      possiblePwd: typeof match.passwd === 'string' ? match.passwd : null, possibleLink: link,
    };
  }

  api.shareByFsid = async function shareByFsid(page, fsid, period, pwdArg, opts = {}) {
    const meta = opts.meta || {};
    const id = String(fsid == null || fsid === '' ? meta.fs_id : fsid);
    const normalized = normalizeSharePeriod(period);
    const pwd = makeSharePassword(pwdArg);
    const attemptId = sha256(String(api.now()) + ':' + id + ':' + Math.random().toString(36).slice(2)).slice(0, 16);
    const base = {
      attemptId, fsid: id, name: meta.name || null, path: meta.path || null, size: meta.size == null ? null : meta.size,
      period: normalized, ok: false, created: false, verified: false, status: 'unknown', reason: null,
    };
    if (!normalized) return { ...base, reason: 'invalid-period' };
    if (!/^\d+$/.test(id) || Number(id) <= 0) return { ...base, reason: 'invalid-fsid' };
    if (!pwd) return { ...base, reason: 'invalid-password' };
    if (!meta.path) return { ...base, reason: 'target-unknown' };
    let baseline = opts.baseline;
    if (!baseline) {
      try { baseline = await api.fetchShares(page); } catch (_) { baseline = null; }
    }
    if (!baseline || baseline.errno !== 0 || baseline.complete !== true || !Array.isArray(baseline.list)) {
      const blocked = { ...base, status: 'blocked', reason: 'incomplete-share-list' };
      shareLedgerPut(blocked);
      return blocked;
    }
    let token;
    try { token = await api.getToken(page); } catch (_) {
      const failed = { ...base, status: 'failed', reason: 'token-unavailable' };
      shareLedgerPut(failed);
      return failed;
    }
    let response = null;
    let requestThrew = false;
    try {
      response = await api.postShareSet(page, {
        fsid: id, period: normalized, pwd, token, targetPath: meta.path,
      });
    } catch (_) { requestThrew = true; }
    let parsed = null;
    if (!requestThrew && response) {
      if (response.json && typeof response.json === 'object') parsed = response.json;
      else if (typeof response.text === 'string') {
        try { parsed = JSON.parse(response.text); } catch (_) { parsed = null; }
      }
    }
    if (!requestThrew && parsed && typeof parsed.errno === 'number' && parsed.errno !== 0) {
      const failed = {
        ...base, status: 'failed', reason: 'api-errno', apiErrno: parsed.errno,
        requestAccepted: false, responseStatus: 'rejected',
      };
      shareLedgerPut(failed);
      return failed;
    }
    const responseLink = parsed && parsed.errno === 0
      ? [parsed.link, parsed.shorturl, parsed.shortUrl].find((x) => typeof x === 'string' && /^https?:\/\//.test(x))
      : null;
    if (!requestThrew && parsed && parsed.errno === 0 && responseLink) {
      const created = {
        ...base, ok: false, created: true, verified: false, status: 'created-unverified',
        link: responseLink,
        shortUrl: typeof parsed.shorturl === 'string' && /^https?:\/\//.test(parsed.shorturl) ? parsed.shorturl : null,
        pwd: typeof parsed.pwd === 'string' && parsed.pwd ? parsed.pwd : pwd,
        shareId: parsed.shareid == null ? (parsed.shareId == null ? null : String(parsed.shareId)) : String(parsed.shareid),
        expiretime: parsed.expiretime == null ? null : parsed.expiretime,
        requestAccepted: true, responseStatus: 'accepted', reason: null,
      };
      shareLedgerPut(created);
      return created;
    }
    const possible = await findPossibleShare(page, baseline, meta, id);
    const unknown = {
      ...base, status: 'unknown',
      reason: requestThrew ? 'request-failed-response-unknown'
        : (parsed && typeof parsed.errno === 'number' ? 'response-missing-link' : 'response-unparseable'),
      requestAccepted: !requestThrew && !!parsed && parsed.errno === 0,
      responseStatus: requestThrew ? 'unknown' : (parsed && parsed.errno === 0 ? 'accepted-incomplete' : 'unknown'),
      ...(possible || {}),
    };
    shareLedgerPut(unknown);
    return unknown;
  };

  api.postShareSet = async function postShareSet(page, args) {
    const token = args.token || await api.getToken(page);
    const body = 'fid_list=' + encodeURIComponent(JSON.stringify([String(args.fsid)])) +
      '&period=' + encodeURIComponent(String(args.period)) +
      '&pwd=' + encodeURIComponent(args.pwd) +
      '&channel=chunlei&schannel=4&clienttype=0&app_id=250528&web=1&bdstoken=' + encodeURIComponent(token);
    return api.requestJson(page, '/share/set?channel=chunlei&clienttype=0&app_id=250528&web=1&bdstoken=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
    });
  };

  api.shareFile = async function shareFile(page, spec, period, pwdArg, opts = {}) {
    const normalized = normalizeSharePeriod(period);
    if (!normalized) return { ok: false, status: 'invalid-argument', reason: 'invalid-period' };
    const pwd = makeSharePassword(pwdArg);
    if (!pwd) return { ok: false, status: 'invalid-argument', reason: 'invalid-password' };
    let resolved;
    try { resolved = await api.resolveTarget(page, spec); } catch (_) { resolved = null; }
    if (!resolved || resolved.ok !== true || !resolved.meta) {
      return { ok: false, status: 'blocked', reason: (resolved && resolved.reason) || 'target-not-found', submitted: false };
    }
    const meta = resolved.meta;
    if (meta.isdir === true) return { ok: false, status: 'invalid-target', reason: 'target-is-directory', submitted: false };
    let baseline = null;
    try { baseline = await api.fetchShares(page); } catch (_) { baseline = null; }
    const attempt = await api.shareByFsid(page, meta.fsid == null ? meta.fs_id : meta.fsid, normalized, pwd, { meta, baseline });
    let final = attempt;
    let negOk = null;
    if (attempt && attempt.created === true) {
      const checked = await api.verifyCreatedShares([attempt], opts);
      negOk = checked.negOk;
      final = checked.attempts[0];
    }
    const result = {
      ...final, ok: !!(final && final.verified === true), status: final && final.status ? final.status : 'failed',
      negOk, verified: !!(final && final.verified === true), targetPath: meta.path || null,
      requestedPeriod: normalized, scope: 'single-file',
    };
    if (result.verified) {
      result.listFile = writeVerifiedShareList([result], { scope: 'single-file', remoteDir: null }).json;
    } else {
      try { fs.rmSync(path.join(root, 'share-list.json'), { force: true }); fs.rmSync(path.join(root, 'share-list.md'), { force: true }); } catch (_) {}
    }
    api.writeJson('share-result.json', result);
    result.resultFile = path.join(root, 'share-result.json');
    api.log('分享结果：' + result.status + '（详情仅写入本地结果文件）');
    return result;
  };

  api.shareDir = async function shareDir(page, remoteDir, opts = {}) {
    const normalized = normalizeSharePeriod(opts.period);
    if (!normalized) return { ok: false, status: 'invalid-argument', reason: 'invalid-period', planned: 0 };
    const pwd = makeSharePassword(opts.pwd);
    if (!pwd) return { ok: false, status: 'invalid-argument', reason: 'invalid-password', planned: 0 };
    let dir;
    try { dir = core.normalizeRemoteDir(remoteDir); } catch (_) { return { ok: false, status: 'invalid-argument', reason: 'invalid-remote-dir', planned: 0 }; }
    // 旧命令以“只分享该目录的直接子项”为默认；递归必须由用户明确指定并进入确认范围。
    const recursive = opts.recursive === true;
    let walk;
    try { walk = await api.walkRemote(page, dir, recursive, {}); } catch (_) { walk = null; }
    if (!walk || walk.complete !== true || !Array.isArray(walk.files) || !Array.isArray(walk.errors) || walk.errors.length > 0) {
      return { ok: false, status: 'blocked', reason: 'scan-incomplete', remoteDir: dir, planned: 0, submitted: false };
    }
    if (walk.files.length === 0) {
      return { ok: true, status: 'empty', reason: null, remoteDir: dir, total: 0, planned: 0, created: 0, verified: 0, failed: 0, unknown: 0, items: [] };
    }
    const targets = [];
    for (const f of walk.files) {
      const fsid = core.fileKey(f);
      if (!fsid) return { ok: false, status: 'blocked', reason: 'file-without-fsid', remoteDir: dir, planned: 0, submitted: false };
      targets.push({
        fsid: String(fsid), name: f.name || path.posix.basename(f.path || ''), path: f.path || null,
        size: f.size == null ? null : f.size, isdir: false,
      });
    }
    targets.sort((a, b) => a.fsid.localeCompare(b.fsid));
    const scope = ['remote-dir', dir, recursive ? 'recursive' : 'direct'];
    const fingerprints = targets.map((t) => ({ ...t }));
    const issue = (reason) => {
      const plan = api.plans.issue({
        command: 'share-dir', scope, targets: fingerprints, meta: { period: normalized, recursive, count: targets.length },
      }, api.planTtlMs);
      return {
        ok: false, status: 'need-confirm', reason, planned: targets.length, total: targets.length,
        planId: plan.id, expiresAt: plan.expiresAt, scope, remoteDir: dir, period: normalized, recursive,
        targets: targets.map((t) => ({ fsid: t.fsid, name: t.name, path: t.path, size: t.size })),
        scanComplete: true, submitted: false,
      };
    };
    if (opts.yes !== true) return issue('need-confirm');
    const found = findConfirmedPlan(opts.planId, 'share-dir', scope, fingerprints);
    if (!found.ok) return issue(found.reason);
    if (!found.plan.meta || found.plan.meta.period !== normalized || found.plan.meta.recursive !== recursive) {
      return issue('plan-stale');
    }
    // 预览到提交之间仍可能发生服务端变更：每个原计划目标都在写入前重新核对。
    for (const target of targets) {
      let checked;
      try {
        checked = await api.verifyTargetSnapshot(page, {
          fs_id: target.fsid, path: target.path, name: target.name, size: target.size, isdir: false,
        });
      } catch (_) {
        checked = { ok: false, reason: 'target-unverified' };
      }
      if (!checked || !checked.ok) {
        const cause = (checked && checked.reason) || 'target-unverified';
        if (['target-changed', 'target-missing', 'target-duplicate-id'].includes(cause)) {
          // 目标集合已变：不消耗确认、不创建；按当前目录重新生成只读计划。
          const fresh = await api.shareDir(page, dir, { ...opts, yes: false, planId: undefined });
          if (fresh && fresh.status === 'need-confirm') {
            return { ...fresh, ok: false, status: 'need-confirm', reason: 'target-changed', cause, submitted: false };
          }
        }
        return {
          ok: false, status: 'blocked', reason: 'target-unverified', cause, remoteDir: dir,
          planned: targets.length, total: targets.length, submitted: false, scanComplete: true,
        };
      }
    }
    const consumed = api.plans.consume(found.plan.id, api.now());
    if (!consumed || consumed.ok !== true) return issue('plan-' + ((consumed && consumed.reason) || 'unavailable'));
    const attempts = [];
    for (const target of targets) {
      let attempt;
      try {
        attempt = await api.shareByFsid(page, target.fsid, normalized, pwd, { meta: target });
      } catch (error) {
        attempt = {
          attemptId: sha256(String(api.now()) + ':' + target.fsid + ':unexpected').slice(0, 16),
          fsid: target.fsid, name: target.name, path: target.path, size: target.size,
          period: normalized, ok: false, created: false, verified: false,
          status: 'unknown', reason: 'unexpected-creation-exception', requestAccepted: false,
        };
        shareLedgerPut(attempt);
      }
      attempts.push(attempt);
    }
    const createdCandidates = attempts.filter((x) => x && x.created === true);
    const checked = await api.verifyCreatedShares(attempts, opts);
    const merged = checked.attempts;
    const verifiedItems = merged.filter((x) => x && x.verified === true);
    const created = merged.filter((x) => x && x.created === true).length;
    const failed = merged.filter((x) => x && !x.created && x.status === 'failed').length;
    const unknown = merged.filter((x) => x && !x.created && x.status !== 'failed').length;
    const pendingCreated = merged.filter((x) => x && x.created && x.status !== 'verified').length;
    let status;
    if (verifiedItems.length === targets.length) status = 'verified';
    else if (verifiedItems.length > 0) status = 'partial';
    else if (created > 0) status = 'unverified';
    else if (attempts.every((x) => x && x.status === 'failed')) status = 'failed';
    else status = 'unknown';
    const ok = verifiedItems.length === targets.length && checked.negOk !== false;
    const list = writeVerifiedShareList(verifiedItems, { scope: 'share-dir', remoteDir: dir, period: normalized });
    const audit = {
      at: api.now(), remoteDir: dir, period: normalized, recursive, status, ok,
      total: targets.length, planned: targets.length, created, verified: verifiedItems.length,
      failed, unknown: unknown + pendingCreated, negOk: checked.negOk, planId: found.plan.id,
      attempts: merged.map(sanitizedAttempt),
    };
    api.writeJson('share-results.json', audit);
    api.log('分享目录：已验证 ' + verifiedItems.length + '/' + targets.length + '，状态 ' + status + '（清单仅写入本地文件）');
    return {
      ...audit, attempts: merged, verifiedItems,
      created: created, failed, unknown: unknown + pendingCreated, pendingCreated,
      listFile: list.json, listMarkdown: list.markdown, resultsFile: path.join(root, 'share-results.json'),
    };
  };

  return api;
}

module.exports = { createPanService, classifyLaunchError };
