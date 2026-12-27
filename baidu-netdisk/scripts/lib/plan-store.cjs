'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function sameJson(a, b) {
  return JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
}

// 确认计划落在独立数据目录的 confirmation-plans 中，不写回技能源码目录。
// 计划只描述范围与目标快照；链接/提取码在单独受限的结果台账，不塞进计划。
function createPlanStore(home, options = {}) {
  if (!home) throw new Error('plan store requires a data directory');
  const dir = path.join(home, 'confirmation-plans');
  const clock = options.now || Date.now;
  const makeId = options.idFactory || randomUUID;
  const defaultTtlMs = Math.max(1000, Number(options.defaultTtlMs) || 10 * 60 * 1000);

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function fileOf(id) {
    const safe = String(id || '');
    if (!/^[A-Za-z0-9_-]+$/.test(safe)) throw new Error('invalid plan id');
    return path.join(dir, safe + '.json');
  }

  function write(plan) {
    ensureDir();
    const file = fileOf(plan.id);
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(plan, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    return plan;
  }

  function get(id) {
    try {
      return JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    } catch (_) {
      return null;
    }
  }

  function all() {
    let names;
    try {
      names = fs.readdirSync(dir).filter((x) => x.endsWith('.json'));
    } catch (_) {
      return [];
    }
    const out = [];
    for (const name of names) {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (p && p.id) out.push(p);
      } catch (_) {
        // 单个损坏计划不能拖垮其他计划；latest 只返回可读且有效的条目。
      }
    }
    return out;
  }

  function issue(input, ttlMs) {
    if (!input || !input.command || !Array.isArray(input.scope) || !Array.isArray(input.targets)) {
      throw new Error('confirmation plan requires command, scope and targets');
    }
    const now = clock();
    const ttl = Math.max(1, Number(ttlMs != null ? ttlMs : input.ttlMs) || defaultTtlMs);
    for (const old of all()) {
      if (old.command === input.command && sameJson(old.scope, input.scope) &&
          old.usedAt == null && old.supersededAt == null) {
        old.supersededAt = now;
        write(old);
      }
    }
    const plan = {
      id: makeId(),
      command: input.command,
      scope: input.scope,
      targets: input.targets,
      createdAt: now,
      expiresAt: now + ttl,
      usedAt: null,
      supersededAt: null,
    };
    if (input.meta != null) plan.meta = input.meta;
    write(plan);
    return plan;
  }

  function consume(id, atMs) {
    let plan;
    try {
      plan = get(id);
    } catch (_) {
      return { ok: false, reason: 'invalid-id' };
    }
    if (!plan) return { ok: false, reason: 'not-found' };
    if (plan.usedAt != null) return { ok: false, reason: 'used' };
    if (plan.supersededAt != null) return { ok: false, reason: 'superseded' };
    const at = atMs == null ? clock() : atMs;
    if (at > plan.expiresAt) return { ok: false, reason: 'expired', plan };
    plan.usedAt = at;
    write(plan);
    return { ok: true, plan };
  }

  function latest(query = {}) {
    const now = clock();
    let best = null;
    for (const p of all()) {
      if (query.command && p.command !== query.command) continue;
      if (query.scope && !sameJson(p.scope, query.scope)) continue;
      if (p.usedAt != null || p.supersededAt != null || now > p.expiresAt) continue;
      if (!best || p.createdAt > best.createdAt) best = p;
    }
    return best;
  }

  return { dir, issue, get, consume, latest, all };
}

module.exports = { createPlanStore, sameJson };
