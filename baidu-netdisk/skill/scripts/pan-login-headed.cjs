// 百度网盘 · 可见窗口登录 v2
// v1 的缺陷：把「刷新二维码」这件必须可靠的事，交给了百度那个实测失效的「点击刷新」链接。
// v2：脚本自己轮换——检测到可见失效遮罩、或到达轮换周期，就重载页面重开登录框，用户无需任何操作。
//     同时把最新二维码导出成大图 shots/qr-latest.png，方便从聊天窗口扫。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('./lib/pw.cjs');

// 数据目录与技能代码目录分离（同 pan.cjs）。可用 BAIDU_PAN_HOME 覆盖。
const DATA_HOME = process.env.BAIDU_PAN_HOME || path.join(os.homedir(), '.dsh', 'baidu-pan');
const ROOT = DATA_HOME;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const STATUS = path.join(ROOT, 'login-headed.log');
const QR = path.join(SHOTS, 'qr-latest.png');

const MAX_WAIT_MS = (Number(process.argv[2]) || 40) * 60 * 1000;
const ROTATE_MS = (Number(process.argv[3]) || 5) * 60 * 1000; // 主动轮换周期

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const QR_SEL = 'img.tang-pass-qrcode-img';

const log = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(STATUS, line + '\n'); } catch {}
};

let CTX = null;
const hasBDUSS = async () => {
  try { return (await CTX.cookies()).some((c) => c.name === 'BDUSS'); } catch { return false; }
};

const visibleExpired = async (page) => {
  for (const sel of ['text=点击刷新', 'text=二维码已失效', 'text=已失效']) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) && (await loc.isVisible())) return true;
    } catch {}
  }
  return false;
};

// 导出二维码大图：元素截图若太小，就用其 src 在新页面里放大重绘后截图（同 context，cookie 一致）
const exportQR = async (ctx, page, why) => {
  try {
    const img = page.locator(QR_SEL).first();
    if (!(await img.count())) { log(`导出二维码失败(${why}): 元素不存在`); return false; }

    let box = null;
    try { box = await img.boundingBox(); } catch {}

    if (box && box.width >= 300) {
      await img.screenshot({ path: QR, timeout: 10000 });
    } else {
      const src = await img.getAttribute('src');
      if (!src) { log(`导出二维码失败(${why}): 无 src`); return false; }
      const abs = src.startsWith('http') ? src : new URL(src, page.url()).href;
      const p2 = await ctx.newPage();
      try {
        await p2.setContent(
          `<body style="margin:0;background:#fff"><img src="${abs}" style="width:600px;height:600px;image-rendering:pixelated"></body>`,
          { waitUntil: 'load' }
        );
        await p2.waitForTimeout(1500);
        const im2 = p2.locator('img').first();
        const bw = await im2.evaluate((el) => el.naturalWidth || 0);
        if (!bw) { log(`导出二维码失败(${why}): 放大页图片未加载`); await p2.close(); return false; }
        await im2.screenshot({ path: QR, timeout: 10000 });
      } finally {
        await p2.close().catch(() => {});
      }
    }
    const st = fs.statSync(QR);
    log(`二维码已导出(${why}) ${st.size}B · 元素宽=${box ? Math.round(box.width) : '?'} -> qr-latest.png`);
    return true;
  } catch (e) {
    log(`导出二维码失败(${why}): ${e.message.split('\n')[0]}`);
    return false;
  }
};

// 重载页面并重开登录框 —— 这是唯一被证明可靠的换码方式
const rotate = async (page, why) => {
  log(`开始轮换二维码（${why}）`);
  await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(3500);
  if (await hasBDUSS()) return true;
  for (const sel of ['button:has-text("去登录")', '.bd-login-button__wrapper', 'text=去登录']) {
    try {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ timeout: 8000 }); break; }
    } catch {}
  }
  await page.waitForSelector(QR_SEL, { timeout: 20000 }).catch(() => log('轮换后等待二维码元素超时'));
  await page.waitForTimeout(2500);
  await exportQR(CTX, page, '轮换后');
  return false;
};

(async () => {
  fs.writeFileSync(STATUS, '', 'utf8');
  log(`启动可见窗口登录 v2 · 最长 ${MAX_WAIT_MS / 60000} 分钟 · 轮换周期 ${ROTATE_MS / 60000} 分钟`);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1240, height: 860 },
    deviceScaleFactor: 1,
    args: [
      '--window-position=80,40',
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  CTX = ctx;

  const page = ctx.pages()[0] || (await ctx.newPage());
  page.on('framenavigated', (fr) => { if (fr === page.mainFrame()) log(`[事件] 导航 -> ${fr.url()}`); });

  await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000);
  log('落地 url = ' + page.url());

  if (await hasBDUSS()) {
    log('profile 里已有 BDUSS，无需登录');
  } else {
    for (const sel of ['button:has-text("去登录")', '.bd-login-button__wrapper', 'text=去登录']) {
      try {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ timeout: 8000 }); log('已打开登录框'); break; }
      } catch {}
    }
    await page.bringToFront().catch(() => {});
    await page.waitForSelector(QR_SEL, { timeout: 20000 }).catch(() => log('等待二维码元素超时'));
    await page.waitForTimeout(2500);
    await exportQR(ctx, page, '首次');
  }

  const t0 = Date.now();
  let loggedIn = false;
  let lastRotate = Date.now();
  let lastTick = Date.now();

  while (Date.now() - t0 < MAX_WAIT_MS) {
    await page.waitForTimeout(2500);

    if (await hasBDUSS()) { loggedIn = true; log('检测到 BDUSS —— 登录成功'); break; }

    // 过期 -> 立刻轮换
    if (await visibleExpired(page)) {
      if (Date.now() - lastRotate > 30000) {
        lastRotate = Date.now();
        if (await rotate(page, '检测到失效遮罩')) { loggedIn = true; log('轮换时发现已登录'); break; }
      }
      continue;
    }

    // 主动轮换（双保险：即使遮罩检测失灵，码也不会烂掉）
    if (Date.now() - lastRotate > ROTATE_MS) {
      lastRotate = Date.now();
      if (await rotate(page, '到达轮换周期')) { loggedIn = true; log('轮换时发现已登录'); break; }
      continue;
    }

    if (Date.now() - lastTick > 60000) {
      lastTick = Date.now();
      log(`等待中… 已 ${Math.round((Date.now() - t0) / 60000)} 分钟`);
    }

    if (ctx.pages().length === 0) { log('页面被关闭，终止'); break; }
  }

  if (!loggedIn) {
    log('未检测到登录态，退出');
    try { await ctx.close(); } catch {}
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
  log('文件/目录名: ' + (names.length ? JSON.stringify(names) : '(未抓到)'));

  await page.screenshot({ path: path.join(SHOTS, 'logged-in-main.png'), timeout: 20000 })
    .then(() => log('主界面截图 -> logged-in-main.png'))
    .catch(() => {});

  const ck = (await ctx.cookies()).map((c) => c.name).filter((n) => /BDUSS|STOKEN|PANWEB|BAIDUID/i.test(n));
  log('关键 cookie: ' + ck.join(', '));

  log('保持窗口 25 秒便于确认 …');
  await page.waitForTimeout(25000);
  await ctx.close();
  log('完成，profile 已落盘');
  process.exit(0);
})().catch((e) => {
  log('FAILED: ' + (e && e.message));
  if (e && e.stack) log(e.stack);
  process.exit(1);
});
