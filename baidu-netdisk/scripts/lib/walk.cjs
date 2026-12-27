'use strict';

// R2：只读目录遍历的有界任务池。
// 任务池只有在「队列为空且在途为 0」时结束；不完整的分页结果只贡献已确认的节点，
// 同时保留 errors，绝不被折叠成“目录为空”。

const { normalizeRemoteDir, joinRemote, remoteName, fileKey } = require('./pan-core.cjs');

const ALLOWED_CONCURRENCY = new Set([1, 2, 4, 8]);

function parseConcurrency(value) {
  if (value == null || value === '') return 8;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || !ALLOWED_CONCURRENCY.has(n)) {
    throw new Error('concurrency 仅支持 1/2/4/8（有界，不提供无上限模式）');
  }
  return n;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {object|null} page 仅用于传入外部边界；真正的查询经 opts.list。
 * @param {string} startDir
 * @param {boolean} recursive
 * @param {{list:Function,concurrency?:number,retries?:number,retryDelayMs?:number,sleep?:Function}} opts
 */
async function walkRemote(page, startDir, recursive, opts = {}) {
  if (!opts || typeof opts.list !== 'function') throw new Error('walkRemote 需要只读 list(dir) 边界');
  const concurrency = parseConcurrency(opts.concurrency);
  const retries = Math.max(0, Math.min(3, Number.isFinite(Number(opts.retries)) ? Number(opts.retries) : 1));
  const retryDelayMs = Math.max(0, Number(opts.retryDelayMs == null ? 100 : opts.retryDelayMs));
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : defaultSleep;
  const root = normalizeRemoteDir(startDir);
  const queue = [root];
  const queuedDirs = new Set([root]);
  const fileMap = new Map();
  const dirMap = new Map();
  const errors = [];
  const waiters = [];
  let active = 0;
  let maxActive = 0;
  let peakQueue = queue.length;
  let complete = true;

  function wakeAll() {
    // 一个 worker 结束只唤醒等待者；实际并发仍由 worker 数封顶。
    while (waiters.length) waiters.shift()();
  }

  function enqueue(dir) {
    if (!recursive || queuedDirs.has(dir)) return;
    queuedDirs.add(dir);
    queue.push(dir);
    if (queue.length > peakQueue) peakQueue = queue.length;
  }

  async function fetchWithBoundedRetry(dir) {
    let res;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        res = await opts.list(dir);
      } catch (e) {
        res = { errno: -1, list: [], complete: false, reason: 'request-failed', message: String(e && e.message || e) };
      }
      if (!res || typeof res !== 'object') {
        res = { errno: -1, list: [], complete: false, reason: 'invalid-response' };
      }
      // 只读查询的暂时网络失败可有限退避；页上限、重复页、缺 ID 等结构性问题不重试。
      const transient = res.reason === 'request-failed' || res.errno === -1;
      if (!transient || attempt === retries) return res;
      await sleep(retryDelayMs);
    }
    return res;
  }

  async function scanDir(dir) {
    const res = await fetchWithBoundedRetry(dir);
    const batch = Array.isArray(res && res.list) ? res.list : [];
    const ok = !!(res && res.errno === 0 && res.complete === true);
    if (!ok) {
      complete = false;
      errors.push({
        dir,
        errno: res && res.errno != null ? res.errno : -1,
        reason: (res && res.reason) || 'incomplete-listing',
        message: res && res.message ? String(res.message).slice(0, 240) : undefined,
      });
    }
    for (const raw of batch) {
      if (!raw || typeof raw !== 'object') continue;
      const id = fileKey(raw);
      if (id == null) {
        // 防某页夹带无稳定 ID 的条目：该目录不能当完整，也不猜它是什么。
        complete = false;
        if (!errors.some((e) => e.dir === dir && e.reason === 'missing-stable-id')) {
          errors.push({ dir, reason: 'missing-stable-id' });
        }
        continue;
      }
      const leaf = raw.name != null ? raw.name : (raw.server_filename != null ? raw.server_filename : '');
      const path = raw.path ? normalizeRemoteDir(raw.path) : joinRemote(dir, leaf);
      const name = raw.name != null ? String(raw.name) : (raw.server_filename != null ? String(raw.server_filename) : remoteName(path));
      if (!name) {
        complete = false;
        errors.push({ dir, reason: 'missing-name', fs_id: id });
        continue;
      }
      const meta = {
        ...raw,
        fs_id: id,
        name,
        path,
        size: raw.size == null || !Number.isFinite(Number(raw.size)) ? null : Number(raw.size),
        isdir: !!raw.isdir,
      };
      if (meta.isdir) {
        if (!dirMap.has(path)) dirMap.set(path, meta);
        enqueue(path);
      } else if (!fileMap.has(id)) {
        fileMap.set(id, meta);
      }
    }
  }

  async function worker() {
    for (;;) {
      if (queue.length) {
        const dir = queue.shift();
        active++;
        if (active > maxActive) maxActive = active;
        try {
          await scanDir(dir);
        } finally {
          active--;
          // 推入的目录与结束事件一起唤醒等待者；下一次检查会先看非空队列。
          wakeAll();
        }
        continue;
      }
      if (active === 0) return;
      await new Promise((resolve) => { waiters.push(resolve); });
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, 64) }, () => worker());
  await Promise.all(workers);
  // 防御性：真正完成时不得仍有排队或在途任务。
  if (queue.length || active) throw new Error('walkRemote 任务池提前退出：仍有排队或在途目录');

  return {
    root,
    recursive: !!recursive,
    files: Array.from(fileMap.values()),
    dirs: Array.from(dirMap.values()),
    errors,
    complete,
    concurrency,
    retries,
    maxActive,
    peakQueue,
    scannedDirs: Array.from(queuedDirs),
  };
}

module.exports = { walkRemote, parseConcurrency };
