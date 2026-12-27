'use strict';

// CLI boundary for the Baidu Netdisk skill.  This module only parses arguments,
// wires the real service, and renders sanitized results.  It deliberately does
// not resolve playwright-core at module load time (pw.cjs exits if unavailable).
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const PROFILE_LOCK_STALE_MS = 30 * 60 * 1000;
const COMMANDS = new Set([
  'verify', 'list', 'search', 'search-dir', 'resolve', 'download', 'download-dir',
  'upload', 'upload-dir', 'share', 'share-dir', 'shares', 'share-cancel', 'login',
]);

const USAGE = [
  '百度网盘 CLI（默认只读 verify；写操作先预览，确认后才执行）',
  '  node pan.cjs verify [--json]',
  '  node pan.cjs list [all|video|audio|doc|other|bt] [--json]',
  '  node pan.cjs search <关键词...> [--ext=pdf] [--path] [--json]',
  '  node pan.cjs search-dir <网盘目录> <关键词...> [--ext=pdf] [--path] [--concurrency=4] [--json]',
  '  node pan.cjs resolve <关键词> | resolve --remote-path=/绝对路径 [--fs-id=ID] [--json]',
  '  node pan.cjs download <关键词> [本地目录] | download --remote-path=/绝对路径 [--fs-id=ID] <本地目录> [--json]',
  '  node pan.cjs download-dir <网盘目录> [本地目录] [--recursive] [--skip-existing] [--concurrency=4] [--json]',
  '  node pan.cjs upload <本地文件> [网盘目录] [--force] [--json]',
  '  node pan.cjs upload-dir <本地目录> [网盘目录] [--force] [--json]',
  '  node pan.cjs share <关键词> [period] [pwd] | share --remote-path=/绝对路径 [--fs-id=ID] [--period=7] [--pwd=Ab12] [--json]',
  '  node pan.cjs share-dir <网盘目录> [--period=7] [--pwd=Ab12] [--recursive] [--json]',
  '  node pan.cjs shares [--expiring=3] [--invalid] [--limit=n] [--json]',
  '  node pan.cjs share-cancel <shareId...> | share-cancel --expired [--json]',
  '  预览成功后：share-dir 追加 --yes --plan=<planId>；share-cancel 追加 --yes --plan=<planId>。',
  '  --plan 是本次预览的范围与时效绑定令牌；不可用上一次范围以外的 ID 代替。',
  '  登录只由用户运行 node scripts/pan-login-headed.cjs 自己完成；本 CLI 不会打开登录页或读取登录数据。',
].join('\n');

const BOOL_OPTS = new Set([
  'json', 'help', 'yes', 'force', 'recursive', 'skip-existing', 'path', 'invalid', 'expired',
]);
const VALUE_OPTS = new Set([
  'period', 'pwd', 'expiring', 'limit', 'concurrency', 'plan', 'remote-path', 'fs-id', 'ext',
]);

function optionSet(command) {
  const flags = ['json', 'help'];
  const values = [];
  const extraFlags = [];
  const add = (...names) => extraFlags.push(...names);
  switch (command) {
    case 'search': add('path'); values.push('ext'); break;
    case 'search-dir': add('path'); values.push('ext', 'concurrency'); break;
    case 'resolve': values.push('remote-path', 'fs-id'); break;
    case 'download': values.push('remote-path', 'fs-id'); break;
    case 'download-dir': add('recursive', 'skip-existing'); values.push('concurrency'); break;
    case 'upload': add('force'); break;
    case 'upload-dir': add('force'); break;
    case 'share': values.push('period', 'pwd', 'remote-path', 'fs-id'); break;
    case 'share-dir': add('yes', 'recursive'); values.push('period', 'pwd', 'plan'); break;
    case 'shares': add('invalid'); values.push('expiring', 'limit'); break;
    case 'share-cancel': add('yes', 'expired'); values.push('plan'); break;
    default: break;
  }
  return { flags: new Set([...flags, ...extraFlags]), values: new Set(values) };
}

function badArg(reason, command, detail) {
  return { ok: false, reason, command: command || null, detail: detail || null };
}

function intOption(value, min, max) {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

function parseArgv(argv) {
  if (!Array.isArray(argv)) return badArg('invalid-arguments');
  if (argv.some((x) => typeof x !== 'string')) return badArg('invalid-arguments');
  const raw = [...argv];
  // 顶层 --help 是预检，不要求命令名；只允许附加机器可读的 --json。
  if (raw.includes('--help') && (raw[0] === '--help' || raw[0] === '--json')) {
    const extra = raw.find((token) => token !== '--help' && token !== '--json');
    if (extra !== undefined) return badArg('unknown-argument', null, extra);
    return { ok: true, help: true, command: null, opts: { json: raw.includes('--json') }, positional: [] };
  }
  const command = raw.length ? raw[0] : 'verify';
  if (!COMMANDS.has(command)) return badArg('unknown-command', null, command);
  const { flags, values } = optionSet(command);
  const positional = [];
  const opts = {};
  const rest = raw.slice(1);
  let endOptions = false;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!endOptions && token === '--') { endOptions = true; continue; }
    if (!endOptions && token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (!flags.has(name) && !values.has(name)) return badArg('unknown-option', command, name);
      if (flags.has(name)) {
        if (eq >= 0) return badArg('unexpected-option-value', command, name);
        opts[name] = true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else {
        if (i + 1 >= rest.length) return badArg('missing-option-value', command, name);
        value = rest[++i];
      }
      if (value === '' || value.startsWith('--')) return badArg('missing-option-value', command, name);
      opts[name] = value;
      continue;
    }
    positional.push(token);
  }
  if (opts.help) return { ok: true, help: true, command, opts, positional };

  // Convert and validate values before creating a service or launching a browser.
  if (opts.period !== undefined) {
    if (!['1', '7', '30', '365', '0'].includes(opts.period)) return badArg('invalid-period', command);
  }
  if (opts.pwd !== undefined && !/^[A-Za-z0-9]{4}$/.test(opts.pwd)) return badArg('invalid-pwd', command);
  if (opts['remote-path'] !== undefined) {
    if (!opts['remote-path'].startsWith('/') || /[\0\r\n]/.test(opts['remote-path'])) return badArg('invalid-remote-path', command);
  }
  if (opts['fs-id'] !== undefined && !/^\d+$/.test(opts['fs-id'])) return badArg('invalid-fs-id', command);
  if (opts['fs-id'] !== undefined && opts['remote-path'] === undefined) return badArg('fs-id-requires-remote-path', command);
  if (opts.concurrency !== undefined) {
    const n = intOption(opts.concurrency, 1, 8);
    if (n === null || ![1, 2, 4, 8].includes(n)) return badArg('invalid-concurrency', command);
    opts.concurrency = n;
  }
  if (opts.limit !== undefined) {
    const n = intOption(opts.limit, 1, 100000);
    if (n === null) return badArg('invalid-limit', command);
    opts.limit = n;
  }
  if (opts.expiring !== undefined) {
    const n = intOption(opts.expiring, 0, 36500);
    if (n === null) return badArg('invalid-expiring', command);
    opts.expiring = n;
  }
  if (opts.plan !== undefined && opts.plan.trim() === '') return badArg('invalid-plan', command);
  if (opts.ext !== undefined && (opts.ext.trim() === '' || /[\\/\0\r\n]/.test(opts.ext))) return badArg('invalid-ext', command);
  if (opts.path && !['search', 'search-dir'].includes(command)) return badArg('invalid-option', command, 'path');

  const count = positional.length;
  let spec;
  const max = (n) => n === null || count <= n;
  if (command === 'verify' || command === 'login' || command === 'shares') {
    if (count !== 0) return badArg('unexpected-positional', command);
  } else if (command === 'list') {
    if (count > 1) return badArg('unexpected-positional', command);
    const category = positional[0] || 'all';
    if (!['all', 'video', 'audio', 'doc', 'other', 'bt'].includes(category)) {
      if (category === 'image') return badArg('unsupported-category', command);
      return badArg('invalid-category', command);
    }
    spec = { category };
  } else if (command === 'search') {
    if (count < 1) return badArg('missing-keyword', command);
    spec = { keywords: positional };
  } else if (command === 'search-dir') {
    if (count < 2) return badArg('missing-arguments', command);
    if (!positional[0].startsWith('/')) return badArg('invalid-remote-path', command);
    spec = { remoteDir: positional[0], keywords: positional.slice(1) };
  } else if (['resolve', 'download', 'share'].includes(command)) {
    if (opts['remote-path'] !== undefined) {
      if (count !== 0) {
        // download accepts only a destination after a target spec.
        if (!(command === 'download' && count === 1)) return badArg('conflicting-target', command);
      }
      const target = { remotePath: opts['remote-path'] };
      if (opts['fs-id'] !== undefined) target.fsId = opts['fs-id'];
      spec = { spec: target, destDir: command === 'download' ? positional[0] : undefined };
    } else {
      if (command === 'resolve' && count !== 1) return badArg(count ? 'unexpected-positional' : 'missing-keyword', command);
      if (command === 'download' && (count < 1 || count > 2)) return badArg('missing-or-extra-argument', command);
      if (command === 'share' && (count < 1 || count > 3)) return badArg('missing-or-extra-argument', command);
      spec = { keyword: positional[0], destDir: positional[1] };
    }
  } else if (command === 'download-dir') {
    if (count < 1 || count > 2) return badArg('missing-or-extra-argument', command);
    if (!positional[0].startsWith('/')) return badArg('invalid-remote-path', command);
    spec = { remoteDir: positional[0], destDir: positional[1] };
  } else if (command === 'upload') {
    if (count < 1 || count > 2) return badArg('missing-or-extra-argument', command);
    spec = { localPath: positional[0], remoteDir: positional[1] || '/' };
  } else if (command === 'upload-dir') {
    if (count < 1 || count > 2) return badArg('missing-or-extra-argument', command);
    if (positional[1] !== undefined && !positional[1].startsWith('/')) return badArg('invalid-remote-path', command);
    spec = { localDir: positional[0], remoteRoot: positional[1] || '/' };
  } else if (command === 'share-dir') {
    if (count !== 1) return badArg('missing-or-extra-argument', command);
    if (!positional[0].startsWith('/')) return badArg('invalid-remote-path', command);
    spec = { remoteDir: positional[0] };
  } else if (command === 'share-cancel') {
    if (opts.expired) {
      if (count) return badArg('conflicting-target', command);
    } else {
      if (count < 1) return badArg('missing-share-id', command);
      if (positional.some((x) => !/^\d+$/.test(x))) return badArg('invalid-share-id', command);
    }
  } else if (command === 'share' && max(3)) {
    // Handled in the shared target branch above.
  }
  if (!max(count)) return badArg('unexpected-positional', command);
  if (command === 'shares' && opts.invalid && opts.expiring !== undefined) return badArg('conflicting-filters', command);
  if (command === 'share') {
    if (opts['remote-path'] === undefined && count >= 2 && opts.period !== undefined && positional[1] !== opts.period) return badArg('conflicting-period', command);
    if (opts['remote-path'] === undefined && count >= 3 && opts.pwd !== undefined && positional[2] !== opts.pwd) return badArg('conflicting-pwd', command);
    if (opts['remote-path'] === undefined && count >= 2 && opts.period === undefined && !['1', '7', '30', '365', '0'].includes(positional[1])) return badArg('invalid-period', command);
    if (opts['remote-path'] === undefined && count >= 3 && opts.pwd === undefined && !/^[A-Za-z0-9]{4}$/.test(positional[2])) return badArg('invalid-pwd', command);
  }
  return { ok: true, command, opts, positional, spec };
}

const SECRET_KEYS = new Set([
  'link', 'shortlink', 'shortlinkurl', 'shorturl', 'short-url', 'pwd', 'password', 'passwd',
  'fulllink', 'shareurl', 'share-url', 'url', 'token', 'bdstoken', 'cookie', 'cookies', 'bduss',
  'authorization', 'headers', 'qrcode', 'qrcodeurl', 'qrcodeweburl', 'possiblepwd', 'possiblelink', 'referer',
]);
const URL_RE = /https?:\/\/[^\s"'<>]+/gi;

function redactText(value) {
  return String(value == null ? '' : value).replace(URL_RE, '[链接已脱敏]');
}

function sanitizeJson(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[循环引用已省略]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeJson(item, seen));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key.toLowerCase())) continue;
    out[key] = sanitizeJson(item, seen);
  }
  return out;
}

function firstLine(value, fallback = '') {
  const s = String(value == null ? '' : value).replace(/\r/g, '');
  const i = s.indexOf('\n');
  return (i >= 0 ? s.slice(0, i) : s).trim() || fallback;
}

function targetSelectionFailed(result) {
  if (!result || result.ok === true) return false;
  // service.resolveTarget 的失败字段是 reason；兼容旧结果里把同一原因放进 status 的形态。
  const reason = result.reason || result.status;
  return ['ambiguous', 'not-found', 'multiple-exact', 'not-unique', 'target-ambiguous-name'].includes(reason);
}

const PREVIEW_REASON_TEXT = Object.freeze({
  'need-confirm': '等待你确认本次预览',
  'plan-required': '缺少本次确认计划 ID；以下是新的预览',
  'plan-expired': '原确认已过期；以下是重新生成的新预览',
  'plan-stale': '目标或范围已变化；以下是重新生成的新预览',
  'plan-mismatch': '确认计划与本次范围不匹配；以下是重新生成的新预览',
  'plan-used': '该计划已使用且不能重放；以下是新的预览',
  'plan-superseded': '该计划已被更新的预览取代；以下是新的预览',
});

function safeText(value, fallback = '未知') {
  const raw = redactText(String(value == null ? '' : value)).replace(/\r/g, '');
  const line = raw.split('\n')[0].replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return line || fallback;
}

function safeBytes(size) {
  if (size == null || size === '') return '未知';
  const n = Number(size);
  return Number.isFinite(n) && n >= 0 ? `${n} 字节` : '未知';
}

function safeTime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '未知';
  const date = new Date(n);
  return Number.isNaN(date.getTime()) ? '未知' : date.toISOString();
}

function sharePeriodText(period) {
  const s = String(period == null ? '' : period);
  if (s === '0') return '永久';
  return /^\d+$/.test(s) ? `${s} 天` : '未知';
}

function cancelStateText(state) {
  return ({
    active: '有效', expired: '过期', dead: '源失效', forever: '永久', unknown: '未知',
  })[state] || safeText(state);
}

function previewSummary(command, result, opts = {}) {
  const isCancel = command === 'share-cancel';
  const targets = Array.isArray(result.targets) ? result.targets.filter((x) => x && typeof x === 'object') : [];
  const planId = safeText(result.planId, '(无)');
  const reason = safeText(result.reason || result.status || 'need-confirm');
  const reasonText = PREVIEW_REASON_TEXT[reason];
  const lines = [
    isCancel
      ? '等待确认：批量撤销分享（本次调用尚未提交写请求，未执行撤销）'
      : '等待确认：批量创建分享（本次调用尚未提交写请求，未执行分享）',
    `计划 ID: ${planId}`,
    `计划有效期至: ${safeTime(result.expiresAt)}（过期后不能执行，请重新预览）`,
  ];
  if (reasonText) lines.push(`预览说明: ${reasonText}`);
  if (isCancel) {
    let scopeText;
    if (Array.isArray(result.scope) && result.scope[0] === 'share-ids') {
      scopeText = '指定分享 ID：' + result.scope.slice(1).map((x) => safeText(x)).join('、');
    } else if (result.mode === 'expired' || (Array.isArray(result.scope) && result.scope[0] === 'condition:expired')) {
      scopeText = '当前清单中已过期或源失效的分享（执行前重新校验，条件范围变化会重新预览）';
    } else {
      scopeText = safeText(Array.isArray(result.scope) ? result.scope.join(' / ') : result.scope);
    }
    lines.push(`范围: ${scopeText}`);
    lines.push(`本次目标（${targets.length} 项${result.planned != null ? `，计划 ${safeText(result.planned)} 项` : ''}）：`);
    if (!targets.length) lines.push('- （无目标）');
    for (const t of targets) {
      const id = safeText(t.shareId ?? t.shareid ?? t.id);
      const targetPath = safeText(t.path ?? t.typicalPath ?? t.name, '(无路径)');
      const state = cancelStateText(t.state ?? t.kind);
      const left = t.daysLeft == null ? '未知' : `${safeText(t.daysLeft)} 天`;
      lines.push(`- 分享 ID: ${id}；路径: ${targetPath}；状态: ${state}；剩余: ${left}`);
    }
    lines.push(`后果: 将向云端提交 ${targets.length} 条撤销分享请求；成功撤销后相应分享的访问链接和提取码失效且不可恢复。`);
    lines.push(`确认边界: 只有核对本次目标、范围和计划有效期后，才可追加 --yes --plan=${planId}。本次调用尚未提交写请求；目标、范围或时效变化必须按新预览重新确认。`);
  } else {
    const dir = safeText(result.remoteDir ?? (Array.isArray(result.scope) ? result.scope[1] : undefined));
    const recursive = typeof result.recursive === 'boolean' ? result.recursive : opts.recursive === true;
    const period = result.period ?? opts.period ?? result.requestedPeriod;
    lines.push(`范围: 目录 ${dir}；${recursive ? '递归包含子目录' : '仅直接子项（不递归）'}`);
    lines.push(`分享期限: ${sharePeriodText(period)}`);
    lines.push(`本次目标（${targets.length} 项${result.planned != null ? `，计划 ${safeText(result.planned)} 项` : ''}）：`);
    if (!targets.length) lines.push('- （无目标）');
    const shown = targets.slice(0, 50);
    for (const t of shown) {
      const id = safeText(t.fsid ?? t.fsId ?? t.fs_id ?? t.id);
      const targetPath = safeText(t.path, '(无路径)');
      lines.push(`- 文件: ${safeText(t.name, '(无名称)')}；路径: ${targetPath}；ID: ${id}；大小: ${safeBytes(t.size)}`);
    }
    if (targets.length > shown.length) lines.push(`- …另有 ${targets.length - shown.length} 项未在文本展开；请用 --json 核对完整目标列表。`);
    lines.push(`后果: 将向云端提交 ${targets.length} 条分享创建请求；成功的分享可能生成可访问的链接和提取码，且不会自动撤销。`);
    lines.push(`确认边界: 只有核对本次目标、范围和分享期限后，才可沿用原参数追加 --yes --plan=${planId}。本次调用尚未提交写请求；目标、范围或时效变化必须按新预览重新确认。`);
  }
  if (result.previewFile) lines.push(`预览文件: ${safeText(result.previewFile)}`);
  return lines.join('\n');
}

function humanSummary(command, result, opts = {}) {
  if (!result || typeof result !== 'object') return `${command}: ${redactText(result)}`;
  if (result.help) return USAGE;
  if (result.status === 'need-confirm') return previewSummary(command, result, opts);
  if (result.status === 'authenticated' || result.status === 'authenticated-empty') {
    return result.status === 'authenticated-empty'
      ? '登录有效；网盘当前无可见文件（空盘不等于未登录）。'
      : '登录有效；只读 API 可用。';
  }
  if (command === 'resolve') {
    const target = result.target || {};
    if (result.ok) {
      return `唯一目标: ${safeText(target.name, '(无名称)')}；大小 ${safeBytes(target.size)}；ID ${safeText(target.fsId)}；路径 ${safeText(target.path)}`;
    }
    const candidates = Array.isArray(result.candidates) ? result.candidates.filter((x) => x && typeof x === 'object') : [];
    if (!candidates.length) return `未唯一确认目标（${safeText(result.status || result.reason || '失败')}）；尚未执行下载、分享或其他写入。`;
    const lines = [
      `未唯一确认目标（${safeText(result.status || result.reason || '失败')}）；候选 ${candidates.length} 项，尚未执行下载、分享或其他写入。`,
      '请逐条核对候选路径、ID 与大小：',
    ];
    const shown = candidates.slice(0, 50);
    for (const candidate of shown) {
      const id = safeText(candidate.fsId ?? candidate.fsid ?? candidate.fs_id, '未知');
      const candidatePath = safeText(candidate.path, '(无路径)');
      lines.push(`- 名称: ${safeText(candidate.name, '(无名称)')}；路径: ${candidatePath}；ID: ${id}；大小: ${safeBytes(candidate.size)}`);
    }
    if (candidates.length > shown.length) lines.push(`- …另有 ${candidates.length - shown.length} 项未在文本展开；请用 --json 核对完整候选列表。`);
    lines.push('请改用完整远端路径并配合 --fs-id=<ID> 复核，或提供更精确关键词。');
    return lines.join('\n');
  }
  if (command === 'list') {
    const files = Array.isArray(result.files) ? result.files : [];
    return [`${result.status || '结果'}；已知 ${result.total ?? files.length} 项`,
      ...files.slice(0, 30).map((f) => `- ${f.isdir ? '[目录] ' : ''}${f.name || f.server_filename || ''}`)].join('\n');
  }
  if (command === 'search' || command === 'search-dir') {
    const files = Array.isArray(result.files) ? result.files : [];
    const at = result.file || result.resultFile || '结果文件';
    return `${result.status || '结果'}；匹配 ${result.matched ?? files.length} 项；结果见 ${at}`;
  }
  if (command === 'shares') {
    const items = Array.isArray(result.items) ? result.items : [];
    return `分享记录 ${items.length} 条${result.limited ? '（已按 --limit 截断）' : ''}；结果见 ${result.file || '结果文件'}`;
  }
  if (command === 'share') {
    if (result.ok && result.verified) {
      const where = result.listFile || result.resultFile || '清单文件';
      return `分享已逐项创建并复核；清单位于: ${where}（链接和提取码不在此处展开）`;
    }
    return `分享结果: ${result.status || '未知'}；未把未复核的结果当作成功。`;
  }
  if (command === 'share-dir') {
    if (result.ok && result.status === 'verified') return `分享目录已创建并逐条复核；清单见 ${result.listFile || result.resultFile || '清单文件'}`;
    return `分享目录结果: ${result.status || '未知'}；已尝试 ${result.planned ?? result.total ?? 0}，已创建 ${result.created ?? 0}，已复核 ${result.verified ?? 0}；未全部成功时请查看逐条清单。`;
  }
  if (command === 'share-cancel') {
    return result.ok ? `已撤销并复核 ${result.cancelled ?? 0} 条（${result.status}）。` : `撤销结果: ${result.status || result.reason || '未确认'}；${result.submitted ? '已提交但未核实完成。' : '未把未核实状态当作成功。'}`;
  }
  if (command === 'download-dir') return `下载目录: ${result.status || '未知'}；完成 ${result.done ?? 0}，跳过 ${result.skipped ?? 0}，失败 ${result.failed ?? 0}。`;
  if (command === 'upload-dir') return `上传目录: ${result.status || '未知'}；完成 ${result.uploaded ?? result.done ?? 0}，未知 ${result.unknown ?? 0}，失败 ${result.failed ?? 0}。`;
  if (command === 'download') return result.ok ? `下载完成: ${result.file || result.path || '(本地文件)'}${result.saved || result.renamed ? '（已避免覆盖）' : ''}` : `下载未确认完成: ${result.status || result.reason || '失败'}。`;
  if (command === 'upload') {
    if (result.ok) return `上传并核对完成: ${result.name || ''} → ${result.targetPath || result.remoteDir || ''}${result.alreadyExisted ? '（已存在，未新增）' : ''}`;
    return `上传未确认成功: ${result.status || result.reason || '失败'}；未把未知结果当作成功。`;
  }
  if (command === 'login') return '请由你在本机终端运行 node scripts/pan-login-headed.cjs 并在可见窗口自行登录；本命令不启动浏览器。';
  if (!result.ok) return `${command}: ${result.status || result.reason || '失败'}`;
  return `${command}: ${result.status || '完成'}`;
}

function acquireProfileLock(profileDir) {
  const lockPath = `${profileDir}.cli-lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const tryCreate = () => {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), owner: randomUUID() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e && e.code === 'EEXIST') return false;
      throw e;
    }
  };
  if (!tryCreate()) {
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
    if (holder && Number.isInteger(holder.pid) && holder.pid !== process.pid) {
      let alive = true;
      try { process.kill(holder.pid, 0); } catch (e) { alive = e && e.code === 'EPERM'; }
      if (!alive) {
        try { fs.unlinkSync(lockPath); } catch {}
        if (tryCreate()) return { ok: true, lockPath, release() { try { fs.unlinkSync(lockPath); } catch {} } };
      }
    }
    return { ok: false, lockPath, reason: 'profile-in-use' };
  }
  return { ok: true, lockPath, release() { try { fs.unlinkSync(lockPath); } catch {} } };
}

async function defaultLaunch(launchOpts, service) {
  const { chromium } = require('./pw.cjs');
  return chromium.launchPersistentContext(launchOpts.profileDir || service.profileDir, {
    headless: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

async function runCli(argv, deps = {}) {
  const writeOut = deps.stdout || ((line) => process.stdout.write(`${line}\n`));
  const writeErr = deps.stderr || ((line) => process.stderr.write(`${line}\n`));
  const parsed = parseArgv(argv);
  const wantsJson = Array.isArray(argv) && argv.some((x) => x === '--json' || (typeof x === 'string' && x.startsWith('--json=')));
  if (!parsed.ok) {
    const result = {
      ok: false, command: parsed.command, status: 'invalid-argument', reason: parsed.reason,
      detail: parsed.detail || null, action: '未创建服务、未启动浏览器。', exitCode: 2,
    };
    if (wantsJson) writeOut(JSON.stringify(result));
    else writeErr(`参数错误（${parsed.reason || 'invalid'}）：未启动任何服务。\n用法见 node scripts/pan.cjs --help`);
    return { exitCode: 2, result };
  }
  if (parsed.help) {
    const result = { ok: true, command: parsed.command || null, status: 'help', help: true };
    if (parsed.opts && parsed.opts.json === true) writeOut(JSON.stringify({ ...result, exitCode: 0 }));
    else writeOut(USAGE);
    return { exitCode: 0, result };
  }
  const { command, opts, positional, spec } = parsed;
  const json = opts.json === true;
  if (command === 'login') {
    const result = { ok: true, command, status: 'login-instruction', authenticated: false };
    writeOut(json ? JSON.stringify(sanitizeJson({ ...result, exitCode: 0 })) : humanSummary('login', result));
    return { exitCode: 0, result };
  }

  let service = null;
  let ctx = null;
  let lock = null;
  let exitCode = 6;
  let result = null;
  const emit = (value, overrideCode) => {
    result = value && typeof value === 'object' ? value : { ok: false, status: String(value), reason: String(value) };
    if (overrideCode !== undefined) exitCode = overrideCode;
    else if (typeof result.exitCode === 'number') exitCode = result.exitCode;
    else if (result.ok) exitCode = 0;
    return { exitCode, result };
  };
  try {
    service = typeof deps.createService === 'function' ? deps.createService() : require('./pan-service.cjs').createPanService();
    service.log = (message) => { if (!json) writeErr(redactText(message)); };
    lock = acquireProfileLock(service.profileDir);
    if (!lock.ok) return emit({
      ok: false, command, status: 'profile-in-use', reason: lock.reason,
      action: '同一浏览器资料目录正被另一进程使用；请等待其结束。此提示不表示登录失效，不要删除资料目录。',
    }, 6);
    const launch = typeof deps.launchBrowser === 'function' ? deps.launchBrowser : defaultLaunch;
    ctx = await launch({ profileDir: service.profileDir, headless: true }, service);
    if (!ctx) throw new Error('browser-context-unavailable');
    let page = null;
    try {
      const pages = typeof ctx.pages === 'function' ? ctx.pages() : [];
      page = Array.isArray(pages) && pages.length ? pages[0] : (typeof ctx.newPage === 'function' ? await ctx.newPage() : null);
    } catch {}
    if (!page) throw new Error('browser-page-unavailable');
    try {
      await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
      return emit({ ok: false, command, status: 'navigation-error', reason: 'navigation-error', authenticated: false }, 6);
    }
    const session = await service.checkSession(page, ctx);
    if (!session || session.authenticated !== true) {
      return emit({ ...(session || { ok: false, status: 'logged-out', authenticated: false }), command, exitCode: 3 }, 3);
    }
    if (session.ok === false || (session.status !== 'authenticated' && session.status !== 'authenticated-empty')) {
      return emit({ ...session, command, exitCode: 6 }, 6);
    }

    if (command === 'verify') {
      return emit({ ...session, command }, 0);
    }
    if (command === 'list') {
      const r = await service.listDirectory(page, ctx, spec.category);
      if (r && r.ok === true) {
        const total = Number.isFinite(r.total) ? r.total : (Array.isArray(r.files) ? r.files.length : 0);
        return emit({ ...r, command, total }, total > 0 ? 0 : 4);
      }
      return emit({ ...(r || { ok: false, status: 'list-error' }), command }, 6);
    }
    if (command === 'search') {
      const r = await service.searchIndex(page, spec.keywords, { ext: opts.ext, pathMatch: opts.path === true });
      let file;
      try {
        file = service.writeJson('search-result.json', {
          at: new Date().toISOString(), command, keywords: spec.keywords, ext: opts.ext || null,
          pathMatch: opts.path === true, ...r, file: 'search-result.json',
        });
      } catch (e) { return emit({ ...r, command, status: r.status || 'result-write-error', ok: false }, 6); }
      const out = { ...r, command, file };
      if (r.status === 'index-capped' || r.capped === true) return emit({ ...out, status: 'index-capped', ok: false }, 6);
      if (r.status === 'api-error' || r.ok === false && r.status !== 'empty') return emit(out, 6);
      return emit(out, r.status === 'empty' ? 4 : 0);
    }
    if (command === 'search-dir') {
      const walkOpts = {};
      if (opts.concurrency !== undefined) walkOpts.concurrency = opts.concurrency;
      const walk = await service.walkRemote(page, spec.remoteDir, true, walkOpts);
      const complete = walk && walk.complete === true && (!Array.isArray(walk.errors) || walk.errors.length === 0);
      const ext = opts.ext ? opts.ext.toLowerCase().replace(/^\./, '') : null;
      const words = spec.keywords.map((w) => w.toLowerCase());
      const known = Array.isArray(walk && walk.files) ? walk.files : [];
      let matched = known.filter((f) => {
        if (!f || f.isdir || f.is_dir) return false;
        const name = String(f.name || f.server_filename || '').toLowerCase();
        const full = String(f.path || '').toLowerCase();
        const target = opts.path ? full : name;
        if (!words.every((w) => target.includes(w))) return false;
        if (ext) {
          const n = String(f.name || f.server_filename || full);
          const dot = n.lastIndexOf('.');
          if (dot < 0 || n.slice(dot + 1).toLowerCase() !== ext) return false;
        }
        return true;
      }).map((f) => ({ ...f, name: firstLine(f.name || f.server_filename || path.posix.basename(String(f.path || '')), '') }));
      const status = complete ? (matched.length ? 'ok' : 'empty') : 'scan-incomplete';
      const out = {
        ok: complete && matched.length > 0, command, status, source: 'api-list', scanComplete: complete, complete,
        dir: spec.remoteDir, keywords: spec.keywords, ext: ext || null, pathMatch: opts.path === true,
        totalMatched: matched.length, matched: matched.length, files: matched,
        dirs: Array.isArray(walk && walk.dirs) ? walk.dirs : [], errors: Array.isArray(walk && walk.errors) ? walk.errors : [],
      };
      let file;
      try { file = service.writeJson('search-dir-result.json', { at: new Date().toISOString(), ...out, file: 'search-dir-result.json' }); }
      catch { return emit({ ...out, status: 'result-write-error', ok: false }, 6); }
      return emit({ ...out, file }, complete ? (matched.length ? 0 : 4) : 6);
    }
    if (command === 'resolve') {
      const resolveSpec = opts['remote-path'] !== undefined ? spec.spec : { keyword: spec.keyword };
      const r = await service.resolveTarget(page, resolveSpec);
      if (!r || !r.ok) {
        const code = targetSelectionFailed(r) ? 5 : 6;
        return emit({ ...(r || {}), command }, code);
      }
      const m = r.meta || {};
      const target = { name: m.name || '', path: m.path || '', fsId: String(m.fs_id ?? m.fsid ?? ''), size: m.size ?? null, isdir: m.isdir === true || m.is_dir === true };
      return emit({ ...r, command, target }, 0);
    }
    if (command === 'download') {
      const resolveSpec = opts['remote-path'] !== undefined ? spec.spec : { keyword: spec.keyword };
      const target = spec.destDir || path.join(service.root, 'downloads');
      const r = await service.downloadFile(ctx, page, resolveSpec, target, {});
      const code = r && r.ok ? 0 : (targetSelectionFailed(r) ? 5 : 6);
      return emit({ ...(r || { ok: false, status: 'download-error' }), command }, code);
    }
    if (command === 'download-dir') {
      const leaf = path.basename(spec.remoteDir.replace(/\/+$/, '')) || 'root';
      const dest = spec.destDir || path.join(service.root, 'downloads', leaf);
      const downloadOptions = { recursive: opts.recursive === true, skipExisting: opts['skip-existing'] === true };
      if (opts.concurrency !== undefined) downloadOptions.concurrency = opts.concurrency;
      const r = await service.downloadDir(ctx, page, spec.remoteDir, dest, downloadOptions);
      return emit({ ...(r || { ok: false, status: 'download-error' }), command }, r && r.ok ? 0 : 6);
    }
    if (command === 'upload') {
      const r = await service.uploadFile(ctx, page, spec.localPath, spec.remoteDir, opts.force === true, {});
      if (r && r.ok) return emit({ ...r, command }, 0);
      const code = r && r.reason === 'conflict' || r.status === 'conflict' ? 7 : (r && ['unknown', 'unverified'].includes(r.status) ? 8 : 6);
      return emit({ ...(r || { ok: false, status: 'upload-error' }), command }, code);
    }
    if (command === 'upload-dir') {
      const r = await service.uploadDir(ctx, page, spec.localDir, spec.remoteRoot, opts.force === true, {});
      if (r && r.ok) return emit({ ...r, command }, 0);
      const unknown = !!r && (
        Number(r.unknown || 0) > 0 || Number(r.pendingCreated || 0) > 0 ||
        ['unknown', 'unverified', 'submitted-unverified'].includes(r.status)
      );
      const progressed = !!r && (Number(r.done ?? r.uploaded ?? 0) > 0 || Number(r.skipped || 0) > 0);
      const mixedFailure = !!r && progressed && (
        Number(r.failed || 0) > 0 || (Array.isArray(r.setupFailures) && r.setupFailures.length > 0)
      );
      const code = unknown || mixedFailure ? 8 : 6;
      return emit({ ...(r || { ok: false, status: 'upload-error' }), command }, code);
    }
    if (command === 'share') {
      // Single target share: keyword or exact spec; period/pwd may be flags or old positional args.
      const resolveSpec = opts['remote-path'] !== undefined
        ? spec.spec : { keyword: spec.keyword };
      const period = opts.period !== undefined ? opts.period : (positional[1] !== undefined ? positional[1] : '7');
      const pwd = opts.pwd !== undefined ? opts.pwd : (positional[2] !== undefined ? positional[2] : '');
      // Validate the old positional forms too before any write.
      if (!['1', '7', '30', '365', '0'].includes(period)) return emit({ ok: false, command, status: 'invalid-argument', reason: 'invalid-period', exitCode: 2 }, 2);
      if (pwd !== '' && !/^[A-Za-z0-9]{4}$/.test(pwd)) return emit({ ok: false, command, status: 'invalid-argument', reason: 'invalid-pwd', exitCode: 2 }, 2);
      const r = await service.shareFile(page, resolveSpec, period, pwd, {});
      if (r && r.ok) return emit({ ...r, command }, 0);
      const code = r && (r.created === true || ['unknown', 'unverified', 'partial'].includes(r.status)) ? 8
        : (targetSelectionFailed(r) ? 5 : 6);
      return emit({ ...(r || { ok: false, status: 'share-error' }), command }, code);
    }
    if (command === 'share-dir') {
      const r = await service.shareDir(page, spec.remoteDir, {
        period: opts.period !== undefined ? opts.period : '7',
        pwd: opts.pwd !== undefined ? opts.pwd : '',
        recursive: opts.recursive === true,
        yes: opts.yes === true,
        planId: opts.plan,
      });
      if (r && r.ok) return emit({ ...r, command }, 0);
      const s = r && r.status;
      const code = ['need-confirm', 'plan-expired', 'plan-mismatch', 'plan-stale'].includes(s) ? 9
        : (r && (r.created > 0 || ['unverified', 'unknown', 'partial', 'submitted-unverified'].includes(s)) ? 8 : 6);
      return emit({ ...(r || { ok: false, status: 'share-error' }), command }, code);
    }
    if (command === 'shares') {
      const r = await service.listShares(page, {
        expiring: opts.expiring,
        invalid: opts.invalid === true,
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      });
      return emit({ ...(r || { ok: false, status: 'shares-error' }), command }, r && r.ok ? 0 : 6);
    }
    if (command === 'share-cancel') {
      const ids = opts.expired ? [] : positional;
      const r = await service.cancelShares(page, ids, { yes: opts.yes === true, planId: opts.plan, expired: opts.expired === true });
      if (r && r.ok) return emit({ ...r, command }, 0);
      const s = r && r.status;
      const code = ['need-confirm', 'plan-expired', 'plan-mismatch', 'plan-stale'].includes(s) ? 9
        : (r && (r.submitted === true || r.cancelled > 0 || ['submitted-unverified', 'unknown', 'partial', 'unverified'].includes(s)) ? 8 : 6);
      return emit({ ...(r || { ok: false, status: 'cancel-error' }), command }, code);
    }
    return emit({ ok: false, command, status: 'unknown-command' }, 6);
  } catch (e) {
    const message = redactText(e && e.message ? e.message : e);
    const resultError = {
      ok: false, command, status: 'error', reason: 'cli-runtime-error', message,
      action: '未将异常状态视作成功；不要据未知结果自动重试写操作。',
    };
    if (command === 'upload' || command === 'upload-dir' || command === 'share' || command === 'share-dir' || command === 'share-cancel') {
      resultError.status = 'unknown';
      exitCode = 8;
    } else {
      resultError.status = 'error';
      exitCode = 6;
    }
    result = resultError;
    return { exitCode, result };
  } finally {
    if (ctx && typeof ctx.close === 'function') {
      try { await ctx.close(); } catch {}
    }
    if (lock && lock.ok && typeof lock.release === 'function') lock.release();
    if (result && !parsed.help && command !== 'login') {
      const sanitized = sanitizeJson(result);
      const withMeta = { ...sanitized, command, exitCode };
      try {
        if (json) writeOut(JSON.stringify(withMeta));
        else writeOut(humanSummary(command, result, opts));
      } catch {}
    }
  }
}

module.exports = { runCli, parseArgv, sanitizeJson, redactText, humanSummary, acquireProfileLock, USAGE };
