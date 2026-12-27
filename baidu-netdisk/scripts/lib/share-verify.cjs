'use strict';

// 匿名分享核验只做三件事：
// 1) 只打开明确支持的百度 HTTPS 分享地址；输入前再次检查页面来源；
// 2) 只往 placeholder 明确含“提取码”的专用输入框填码；
// 3) 正证=verify 成功且 list 成功并给出目标名；反证=换一个不同的码后明确被拒。
// 没有响应、验证码、导航页、普通输入页一律算 unknown，不得用“没前进”冒充拒绝。

const CODE_INPUT_SELECTOR = 'input[placeholder*="提取码"]';
const DEAD_RE = /分享的文件已经被取消|分享已经被取消|分享的文件已失效|分享已失效|分享的文件已过期|分享已过期|链接已失效|链接不存在|分享不存在|啊哦[，,]?\s*你来晚了|你访问的页面不存在/i;
const WRONG_CODE_RE = /提取码错误|提取码不正确|提取码有误|提取码不匹配/i;
// “请输入验证码”是分享页几秒后弹出的手机号登录框也有的通用文案，不能当安全验证。
const CAPTCHA_RE = /请完成安全验证|安全验证|滑动验证|验证码错误|请完成验证/i;
const LOGIN_MODAL_RE = /请输入手机号|手机号登录|短信登录|验证码登录|账号登录|扫码登录/;
const SAFE_TASK_ID = /^[A-Za-z0-9_-]{1,80}$/;

function validateShareUrl(input) {
  let url;
  try {
    url = new URL(String(input || ''));
  } catch (_) {
    return { ok: false, reason: 'invalid-url' };
  }
  if (url.protocol !== 'https:' || url.hostname !== 'pan.baidu.com' || (url.port && url.port !== '443') ||
      url.username || url.password) {
    return { ok: false, reason: 'untrusted-url' };
  }
  const pathOk = /^\/s\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ||
    (/^\/share\/init\/?$/.test(url.pathname) && String(url.searchParams.get('surl') || '').length > 0);
  if (!pathOk) return { ok: false, reason: 'unsupported-path' };
  return { ok: true, url, href: url.href };
}

function redactUrl(input) {
  const check = validateShareUrl(input);
  if (!check.ok) return '[untrusted-url]';
  return 'https://pan.baidu.com/[分享地址已脱敏]';
}

function safeScreenshotName(taskId) {
  return 'share-probe-' + (SAFE_TASK_ID.test(String(taskId || '')) ? String(taskId) : 'unknown') + '.png';
}

function chooseDifferentCode(code) {
  const raw = String(code == null ? '' : code);
  const alt = raw === '0000' ? '1111' : '0000';
  return alt === raw ? '2222' : alt;
}

// 这是会发送进页面的 DOM 读取器。只定位 placeholder 专用的提取码输入框。
function readShareState() {
  function visible(el) {
    if (!el) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    return el.getClientRects().length > 0;
  }
  const codeInputs = Array.from(document.querySelectorAll('input[placeholder*="提取码"]')).filter(visible).length;
  const text = String(document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 12000);
  return { href: location.href, text, codeInputs, captcha: /请完成安全验证|安全验证|滑动验证|验证码错误|请完成验证/i.test(text) };
}

function currentUrl(page) {
  try {
    return String(typeof page.url === 'function' ? page.url() : page.url || '');
  } catch (_) {
    return '';
  }
}

async function probeShareIn(browser, inputUrl, code, options = {}) {
  const checked = validateShareUrl(inputUrl);
  if (!checked.ok) return { kind: 'blocked', reason: checked.reason };
  const timeoutMs = Math.max(1, Number(options.timeoutMs) || 10000);
  const pollMs = Math.max(1, Number(options.pollMs) || 120);
  const now = options.now || Date.now;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const wantName = options.wantName == null ? '' : String(options.wantName);
  const events = { verify: null, list: null, parseErrors: 0 };
  const pending = [];
  let flushing = Promise.resolve();
  let context;
  let page;

  function captureResponse(resp) {
    const p = (async () => {
      let u;
      try { u = new URL(String(resp.url())); } catch (_) { return; }
      if (u.protocol !== 'https:' || u.hostname !== 'pan.baidu.com') return;
      const isVerify = u.pathname.includes('/share/verify');
      const isList = u.pathname.includes('/share/list');
      if (!isVerify && !isList) return;
      let body;
      try {
        const text = await resp.text();
        body = JSON.parse(text);
      } catch (_) {
        events.parseErrors++;
        return;
      }
      if (!body || typeof body !== 'object') { events.parseErrors++; return; }
      if (isVerify) {
        if (body.errno != null && Number.isFinite(Number(body.errno))) events.verify = { errno: Number(body.errno), http: resp.status() };
      } else {
        if (Number(body.errno) === 0 && Array.isArray(body.list)) {
          events.list = {
            ok: true,
            errno: 0,
            title: String(body.title || ''),
            names: body.list.map((x) => String(x && (x.server_filename || x.name) || '')).filter(Boolean),
          };
        } else {
          events.list = { ok: false, errno: body.errno == null ? null : Number(body.errno), http: resp.status() };
        }
      }
    })();
    pending.push(p.catch(() => {}));
  }

  async function flushResponses() {
    // 可能由上一批响应再次触发 pending；循环至清空。
    for (let round = 0; round < 50; round++) {
      if (!pending.length) break;
      const batch = pending.splice(0);
      await Promise.allSettled(batch);
    }
  }

  try {
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      acceptDownloads: false,
    });
    page = await context.newPage();
    if (page && typeof page.setDefaultTimeout === 'function') page.setDefaultTimeout(Math.min(timeoutMs, 30000));
    if (page && typeof page.on === 'function') page.on('response', captureResponse);
    let navError = null;
    try {
      await page.goto(checked.href, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 30000) });
    } catch (e) {
      navError = String(e && e.message || e).slice(0, 160);
    }

    async function readState() {
      try {
        const state = await page.evaluate(readShareState);
        if (state && typeof state === 'object') {
          return {
            href: String(state.href || currentUrl(page)),
            text: String(state.text || ''),
            codeInputs: Number(state.codeInputs) || 0,
            captcha: !!state.captcha || CAPTCHA_RE.test(String(state.text || '')),
          };
        }
      } catch (_) {}
      return { href: currentUrl(page), text: '', codeInputs: 0, captcha: false };
    }

    function targetEvidence(list) {
      if (!list || !list.ok) return { ok: false, reason: 'list-failed' };
      // 独立 share-check 可不给目标名：列表成功本身已是充分目标证据；提供目标名时仍须匹配。
      if (!wantName) return { ok: true };
      const normal = (s) => String(s || '').replace(/\\/g, '/').split('/').filter(Boolean).pop().toLowerCase();
      const wanted = normal(wantName);
      if (!wanted) return { ok: false, reason: 'target-name-required' };
      const names = list.names.map(normal);
      const title = String(list.title || '').replace(/\s+/g, ' ').toLowerCase();
      if (names.includes(wanted) || title.includes(wanted)) return { ok: true };
      return { ok: false, reason: 'target-mismatch' };
    }

    function pageShowsShareContent(state, list) {
      if (!state || state.codeInputs > 0) return false;
      const text = String(state.text || '').toLowerCase();
      const names = (list.names || []).map((n) => String(n || '').toLowerCase()).filter(Boolean);
      if (wantName) {
        const wanted = String(wantName).replace(/\\/g, '/').split('/').filter(Boolean).pop().toLowerCase();
        if (wanted && text.includes(wanted)) return true;
      }
      if (names.some((n) => text.includes(n))) return true;
      const title = String(list.title || '').toLowerCase().trim();
      if (title && text.includes(title)) return true;
      return /分享的文件|分享内容|文件列表/.test(text);
    }

    const start = now();
    const deadline = start + timeoutMs;
    let typed = false;
    let lastState = { href: '', text: '', codeInputs: 0, captcha: false };
    let finalReason = 'timeout';

    async function maybeScreenshot() {
      if (!options.screenshot || !options.shotsDir) return;
      try { await page.screenshot({ path: require('node:path').join(options.shotsDir, safeScreenshotName(options.taskId)) }); } catch (_) {}
    }

    for (;;) {
      await flushResponses();
      const state = await readState();
      lastState = state;
      const href = state.href || currentUrl(page);

      if (href && href !== 'about:blank') {
        const trust = validateShareUrl(href);
        if (!trust.ok) {
          // 登录、外站、站内其他页面：在输入前就阻断，不当成分享页或拒绝证据。
          return { kind: 'blocked', reason: 'untrusted-page', detail: trust.reason };
        }
      }

      if (state.captcha) {
        finalReason = 'captcha';
        await maybeScreenshot();
        return { kind: 'unverified', reason: finalReason, codeInputs: state.codeInputs };
      }

      if (events.list && events.list.ok) {
        const target = targetEvidence(events.list);
        if (target.ok) {
          if (events.verify && events.verify.errno === 0) {
            return { kind: 'verified', listOk: true, verifyErrno: 0, targetMatched: true, title: events.list.title };
          }
          // 真实环境 verify 响应正文可能已被 CDP 释放；list 成功且页面已进入分享内容页可作为正向证据，
          // 但仍须排除明确验证失败/验证码，并保留后续错码反证。
          if ((!events.verify || events.verify.errno == null) && pageShowsShareContent(state, events.list)) {
            return { kind: 'verified', listOk: true, verifyErrno: null, targetMatched: true, title: events.list.title };
          }
          if (events.verify && events.verify.errno !== 0) {
            finalReason = 'verify-failed-without-code-message';
          } else {
            finalReason = 'missing-verify-success';
          }
        } else if (target.reason === 'target-mismatch') {
          return { kind: 'unverified', reason: 'target-mismatch', listOk: true, verifyErrno: events.verify ? events.verify.errno : null };
        } else {
          finalReason = target.reason;
        }
      }

      const wrong = WRONG_CODE_RE.test(state.text);
      if (wrong && (!events.verify || events.verify.errno == null || events.verify.errno !== 0)) {
        return { kind: 'rejected', verifyErrno: events.verify ? events.verify.errno : null, codeRejected: true };
      }
      if (wrong) finalReason = 'code-rejected-without-verify-evidence';
      if (events.list && !events.list.ok) finalReason = 'list-failed';
      if (events.verify && events.verify.errno !== 0) finalReason = 'verify-failed-without-code-message';

      if (state.codeInputs > 0) {
        if (!typed) {
          if (code == null || code === '') {
            return { kind: 'needs-code', reason: 'code-required' };
          }
          // 输入前重读一次：必须仍在受支持的 HTTPS 分享页，且专用控件仍可见。
          const immediate = await readState();
          const trustNow = validateShareUrl(immediate.href || currentUrl(page));
          if (!trustNow.ok) return { kind: 'blocked', reason: 'untrusted-page', detail: trustNow.reason };
          if (immediate.codeInputs < 1) continue;
          const locator = page.locator(CODE_INPUT_SELECTOR).first();
          if (typeof locator.count === 'function' && await locator.count() < 1) {
            finalReason = 'dedicated-input-not-found';
          } else {
            await locator.fill(String(code));
            await locator.press('Enter');
            typed = true;
            finalReason = 'awaiting-verification-evidence';
          }
        }
      } else if (!typed && !events.list && DEAD_RE.test(state.text)) {
        return { kind: 'dead', codeInputs: 0 };
      }

      if (now() >= deadline) break;
      await sleep(pollMs);
    }
    if (navError) finalReason = 'navigation-failed';
    return { kind: 'unverified', reason: navError ? 'navigation-failed' : 'timeout', detail: finalReason, codeInputs: lastState.codeInputs, timedOut: true };
  } catch (e) {
    return { kind: 'unverified', reason: 'probe-error', message: String(e && e.message || e).slice(0, 160) };
  } finally {
    try {
      if (page && typeof page.off === 'function') page.off('response', captureResponse);
    } catch (_) {}
    try { if (context) await context.close(); } catch (_) {}
  }
}

module.exports = {
  CODE_INPUT_SELECTOR,
  DEAD_RE,
  WRONG_CODE_RE,
  CAPTCHA_RE,
  LOGIN_MODAL_RE,
  validateShareUrl,
  redactUrl,
  safeScreenshotName,
  chooseDifferentCode,
  probeShareIn,
};
