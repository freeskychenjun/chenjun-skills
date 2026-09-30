// 百度网盘 · 常驻登录 v3
// v2 的教训：
//   1) 不能用 naturalWidth 判断二维码是否过期——过期只是被遮罩盖住，图片仍解码正常。
//      改为检测「可见的失效/刷新遮罩」。
//   2) 页面异动必须留证据（全页截图 + URL 变化日志），否则失败后无从复盘。
// 用法: node pan-login.cjs [最长等待分钟数]
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const STATUS = path.join(ROOT, 'login-status.log');
const QR = path.join(SHOTS, 'qr-latest.png');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const MAX_WAIT_MS = (Number(process.argv[2]) || 15) * 60 * 1000;
const QR_SEL = 'img.tang-pass-qrcode-img';

const log = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(STATUS, line + '\n'); } catch {}
};

let CTX = null;

// 登录态：BDUSS 是百度系登录的核心 cookie
const hasBDUSS = async () => {
  try { return (await CTX.cookies()).some((c) => c.name === 'BDUSS'); } catch { return false; }
};

// 可见的「已失效/点击刷新」遮罩 —— 这才是二维码过期的真判据
const visibleExpiredOverlay = async (page) => {
  for (const sel of ['text=点击刷新', 'text=二维码已失效', 'text=已失效']) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) && (await loc.isVisible())) return loc;
    } catch {}
  }
  return null;
};

// 二维码元素是否可见（过期后会被隐藏）
const qrVisible = async (page) => {
  try {
    const img = page.locator(QR_SEL).first();
    if (!(await img.count())) return false;
    return await img.isVisible();
  } catch { return false; }
};

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// 异常留证：全页截图 + 记录 url/title
const forensics = async (page, why) => {
  const f = path.join(SHOTS, `anomaly-${stamp()}.png`);
  try {
    await page.screenshot({ path: f, timeout: 15000 });
    log(`[取证] ${why} -> ${path.basename(f)}`);
  } catch (e) {
    log(`[取证] ${why} 截图也失败: ${e.message.split('\n')[0]}`);
  }
  try { log(`[取证] url=${page.url()} title=${await page.title()}`); } catch {}
};

const captureQR = async (page, why) => {
  try {
    const img = page.locator(QR_SEL).first();
    if (!(await img.count())) { log(`截图失败(${why}): 元素不存在`); return false; }
    await img.screenshot({ path: QR, timeout: 8000 });
    const st = fs.statSync(QR);
    log(`二维码已保存(${why}) ${st.size}B 元素可见=${await qrVisible(page)}`);
    return true;
  } catch (e) {
    log(`截图失败(${why}): ${e.message.split('\n')[0]}`);
    await forensics(page, `截图失败(${why})`);
    return false;
  }
};

// 重新走一遍「打开登录面板」，保证拿到全新二维码
const reopenLogin = async (page) => {
  log('重新加载页面以获取新二维码 …');
  await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(4000);
  if (await hasBDUSS()) return true;
  for (const sel of ['button:has-text("去登录")', '.bd-login-button__wrapper', 'text=去登录']) {
    try {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ timeout: 8000 }); log('已点击去登录: ' + sel); break; }
    } catch {}
  }
  await page.waitForSelector(QR_SEL, { timeout: 20000 }).catch(() => log('等待二维码元素超时'));
  await page.waitForTimeout(2000);
  return false;
};

(async () => {
  fs.writeFileSync(STATUS, '', 'utf8');
  log(`启动登录流程 v3 · 最长等待 ${MAX_WAIT_MS / 60000} 分钟`);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 3,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  CTX = ctx;

  const page = ctx.pages()[0] || (await ctx.newPage());

  // 监听一切页面/弹窗变化
  ctx.on('page', (p) => log(`[事件] 新页面: ${p.url()}`));
  page.on('framenavigated', (fr) => { if (fr === page.mainFrame()) log(`[事件] 主框架导航 -> ${fr.url()}`); });
  page.on('popup', (p) => log(`[事件] popup -> ${p.url()}`));
  page.on('console', (m) => { if (m.type() === 'error') log(`[控制台错误] ${m.text().slice(0, 120)}`); });

  await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000);
  log('落地 url = ' + page.url());

  if (await hasBDUSS()) {
    log('profile 里已有 BDUSS，无需扫码');
  } else {
    for (const sel of ['button:has-text("去登录")', '.bd-login-button__wrapper', 'text=去登录']) {
      try {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ timeout: 8000 }); log('已点击去登录: ' + sel); break; }
      } catch (e) { log('点击失败 ' + sel + ' -> ' + e.message.split('\n')[0]); }
    }
    await page.waitForSelector(QR_SEL, { timeout: 25000 }).catch(() => log('等待二维码元素超时'));
    await page.waitForTimeout(2500);
    await captureQR(page, '首次');
  }

  const t0 = Date.now();
  let loggedIn = false;
  let lastClick = 0;
  let lastUrl = page.url();
  let staleTicks = 0;

  while (Date.now() - t0 < MAX_WAIT_MS) {
    await page.waitForTimeout(2500);

    if (await hasBDUSS()) { loggedIn = true; log('检测到 BDUSS —— 登录成功'); break; }

    const url = page.url();
    if (url !== lastUrl) { log(`URL 变化: ${lastUrl} -> ${url}`); lastUrl = url; await forensics(page, 'URL 变化'); }

    // 判据一：可见的失效遮罩 -> 点刷新
    const overlay = await visibleExpiredOverlay(page);
    if (overlay) {
      if (Date.now() - lastClick > 10000) {
        log('检测到可见的失效遮罩，点击刷新');
        await overlay.click({ timeout: 5000 }).catch((e) => log('点击刷新失败: ' + e.message.split('\n')[0]));
        lastClick = Date.now();
        await page.waitForTimeout(3000);
        await captureQR(page, '刷新后');
      }
      continue;
    }

    // 判据二：二维码元素不可见 -> 重新打开登录面板
    if (!(await qrVisible(page))) {
      staleTicks++;
      log(`二维码元素不可见（第 ${staleTicks} 次）`);
      await forensics(page, '二维码元素不可见');
      if (staleTicks >= 2 && Date.now() - lastClick > 15000) {
        lastClick = Date.now();
        staleTicks = 0;
        if (await reopenLogin(page)) { loggedIn = true; log('重新加载时已处于登录态'); break; }
        await captureQR(page, '重开面板后');
      }
      continue;
    }
    staleTicks = 0;
  }

  if (!loggedIn) {
    log('等待超时，未检测到登录态');
    await forensics(page, '最终超时');
    await ctx.close();
    process.exit(2);
  }

  log('进入 /disk/main 校验 …');
  await page.goto('https://pan.baidu.com/disk/main', { waitUntil: 'domcontentloaded', timeout: 60000 })
    .catch((e) => log('goto main 异常: ' + e.message.split('\n')[0]));
  await page.waitForTimeout(12000);

  log('url   = ' + page.url());
  log('title = ' + (await page.title()));

  const names = await page.evaluate(() => {
    const pick = [];
    document.querySelectorAll('[class*=file-name],[class*=FileName],[class*=file_name],[class*=item-name],[class*=name-text]').forEach((e) => {
      const t = (e.innerText || '').trim();
      if (t) pick.push(t.slice(0, 80));
    });
    return [...new Set(pick)].slice(0, 40);
  });
  log('文件/目录名: ' + (names.length ? JSON.stringify(names) : '(未抓到，稍后单独处理选择器)'));

  await page.screenshot({ path: path.join(SHOTS, 'logged-in-main.png'), timeout: 20000 })
    .then(() => log('主界面截图 -> logged-in-main.png'))
    .catch((e) => log('主界面截图失败: ' + e.message.split('\n')[0]));

  const ck = (await ctx.cookies()).map((c) => c.name).filter((n) => /BDUSS|STOKEN|PANWEB|BAIDUID/i.test(n));
  log('关键 cookie: ' + ck.join(', '));

  await ctx.close();
  log('登录流程完成，profile 已落盘');
  process.exit(0);
})().catch((e) => {
  log('FAILED: ' + (e && e.message));
  if (e && e.stack) log(e.stack);
  process.exit(1);
});
