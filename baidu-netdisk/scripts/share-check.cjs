'use strict';

// 匿名检查一个明确支持的百度分享地址。只使用隔离上下文和共享验证器，
// 不读取登录目录；默认不截图，日志绝不输出完整链接与提取码。
const fs = require('node:fs');
const { validateShareUrl, probeShareIn } = require('./lib/share-verify.cjs');

const USAGE = [
  '用法: node share-check.cjs <https://pan.baidu.com/s/...> [提取码] [--json]',
  '  可选: --screenshot --shots-dir=<目录> [--task-id=<字母数字_-最多80位>] [--timeout=<毫秒>]',
  '  未提供目标名：验证被接受且列表成功即判 verified；提供目标名才核对名称。',
  '  退出码: 0=正证通过(verified)；4=明确拒绝/失效/需码；6=未知或阻断；2=参数错误。',
  '  截图必须显式 --screenshot，文件名仅由任务 ID 生成；不输出完整链接、码、标题或个人资料。',
].join('\n');

function parse(argv) {
  const opts = { timeoutMs: 30000, screenshot: false, taskId: 'auto-' + Date.now().toString(36) };
  const positional = [];
  for (const token of argv) {
    if (token === '--json') { opts.json = true; continue; }
    if (token === '--screenshot') { opts.screenshot = true; continue; }
    if (token === '--help' || token === '-h') { opts.help = true; continue; }
    if (token.startsWith('--')) {
      const m = /^--(timeout|shots-dir|task-id)=(.*)$/.exec(token);
      if (!m) return { ok: false, reason: 'unknown-option' };
      if (!m[2]) return { ok: false, reason: 'missing-option-value' };
      if (m[1] === 'timeout') opts.timeoutMs = /^\d+$/.test(m[2]) ? Number(m[2]) : NaN;
      else if (m[1] === 'shots-dir') opts.shotsDir = m[2];
      else opts.taskId = m[2];
      continue;
    }
    positional.push(token);
  }
  if (opts.help) return { ok: true, opts, positional, help: true };
  if (positional.length < 1 || positional.length > 2) return { ok: false, reason: 'expected-url-and-optional-code', json: !!opts.json };
  if (!Number.isSafeInteger(opts.timeoutMs) || opts.timeoutMs < 1 || opts.timeoutMs > 300000) {
    return { ok: false, reason: 'invalid-timeout', json: !!opts.json };
  }
  const pwd = positional[1] || '';
  if (pwd && !/^[A-Za-z0-9]{4}$/.test(pwd)) return { ok: false, reason: 'invalid-code', json: !!opts.json };
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(opts.taskId)) return { ok: false, reason: 'invalid-task-id', json: !!opts.json };
  if (opts.screenshot && !opts.shotsDir) return { ok: false, reason: 'screenshots-need-shots-dir', json: !!opts.json };
  return { ok: true, opts, positional, url: positional[0], pwd };
}

function publicResult(result) {
  const source = result && typeof result === 'object' ? result : {};
  const out = {
    command: 'share-check',
    kind: String(source.kind || 'unverified'),
    status: String(source.kind || 'unverified'),
  };
  for (const key of ['reason', 'verifyErrno', 'codeRejected', 'listOk', 'targetMatched', 'codeInputs', 'timedOut']) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

function exitCodeFor(result) {
  const kind = result && result.kind;
  if (kind === 'verified') return 0;
  if (['rejected', 'dead', 'needs-code'].includes(kind)) return 4;
  return 6;
}

async function defaultLaunchBrowser() {
  // 只有实际命令行运行到这一步才解析浏览器依赖；测试可完全注入浏览器边界。
  const { chromium } = require('./lib/pw.cjs');
  return chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
}

async function runShareCheck(argv, deps = {}) {
  const out = deps.stdout || ((line) => process.stdout.write(String(line) + '\n'));
  const err = deps.stderr || ((line) => process.stderr.write(String(line) + '\n'));
  const parsed = parse(Array.isArray(argv) ? argv : []);
  if (!parsed.ok) {
    const result = { command: 'share-check', kind: 'invalid-argument', status: 'invalid-argument', reason: parsed.reason };
    if (parsed.json) out(JSON.stringify(result));
    else err('[ck] 参数错误：' + parsed.reason + '\n' + USAGE);
    return { exitCode: 2, result };
  }
  if (parsed.help) { out(USAGE); return { exitCode: 0, result: { kind: 'help' } }; }
  const checked = validateShareUrl(parsed.url);
  if (!checked.ok) {
    const result = { command: 'share-check', kind: 'invalid-argument', status: 'invalid-argument', reason: checked.reason };
    if (parsed.opts.json) out(JSON.stringify(result));
    else err('[ck] 拒绝：只接受可信的百度 HTTPS 分享地址（' + checked.reason + '）。');
    return { exitCode: 2, result };
  }
  let browser = null;
  let result;
  try {
    if (parsed.opts.screenshot) fs.mkdirSync(parsed.opts.shotsDir, { recursive: true });
    browser = await (deps.launchBrowser || defaultLaunchBrowser)();
    const probe = deps.probeShareIn || probeShareIn;
    result = await probe(browser, checked.href, parsed.pwd, {
      timeoutMs: parsed.opts.timeoutMs,
      screenshot: parsed.opts.screenshot,
      shotsDir: parsed.opts.shotsDir,
      taskId: parsed.opts.taskId,
      wantName: '',
    });
  } catch (_) {
    result = { kind: 'unverified', reason: 'launcher-or-probe-error' };
  } finally {
    if (browser && typeof browser.close === 'function') {
      try { await browser.close(); } catch (_) {}
    }
  }
  const safe = publicResult(result);
  if (parsed.opts.json) out(JSON.stringify(safe));
  else out('[ck] ' + safe.kind + (safe.reason ? '（' + safe.reason + '）' : ''));
  return { exitCode: exitCodeFor(safe), result: safe };
}

if (require.main === module) {
  runShareCheck(process.argv.slice(2)).then((r) => { process.exitCode = r.exitCode; }).catch(() => {
    process.stderr.write('[ck] 检查失败（未输出链接或提取码）\n');
    process.exitCode = 6;
  });
}

module.exports = { runShareCheck, parse, publicResult, exitCodeFor, USAGE };
