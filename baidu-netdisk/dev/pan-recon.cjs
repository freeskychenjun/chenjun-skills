// 百度网盘 · 侦察：登录状态 + 二维码定位
// 用持久化 profile（cookie 落盘），每次运行独立进程，不依赖 daemon
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const page = ctx.pages()[0] || (await ctx.newPage());

  console.log('[pan] goto https://pan.baidu.com/ ...');
  try {
    await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    console.log('[pan] goto 异常（继续）:', e.message);
  }

  // 给前端渲染/跳转留时间
  await page.waitForTimeout(6000);

  console.log('[pan] final url =', page.url());
  console.log('[pan] title     =', await page.title());

  // 登录态判据：BDUSS cookie
  const cookies = await ctx.cookies();
  const names = cookies.map((c) => c.name);
  const hasBDUSS = names.includes('BDUSS');
  console.log('[pan] cookie 数量 =', cookies.length);
  console.log('[pan] 有 BDUSS(登录态) =', hasBDUSS);
  console.log('[pan] 关键 cookie =', names.filter((n) => /BDUSS|STOKEN|BAIDUID|PANWEB/i.test(n)).join(', ') || '(无)');

  // 找二维码/登录元素
  const probe = await page.evaluate(() => {
    const out = { imgs: [], canvases: [], loginish: [] };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    document.querySelectorAll('img').forEach((im) => {
      const b = box(im);
      if (b.w < 80 || b.h < 80) return; // 只要大图
      out.imgs.push({
        cls: (im.className || '').toString().slice(0, 60),
        id: im.id || '',
        src: (im.getAttribute('src') || '').slice(0, 70),
        nat: im.naturalWidth + 'x' + im.naturalHeight,
        box: b,
      });
    });
    document.querySelectorAll('canvas').forEach((cv) => {
      const b = box(cv);
      if (b.w < 80 || b.h < 80) return;
      out.canvases.push({ cls: (cv.className || '').toString().slice(0, 60), id: cv.id || '', box: b });
    });
    document.querySelectorAll('[class*=qrcode],[class*=QrCode],[class*=qr-code],[class*=login],[class*=Login]').forEach((el) => {
      const b = box(el);
      if (b.w < 40 || b.h < 40) return;
      out.loginish.push({
        tag: el.tagName,
        cls: (el.className || '').toString().slice(0, 70),
        id: el.id || '',
        txt: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60),
        box: b,
      });
    });
    return out;
  });

  console.log('[pan] --- 大图 img ---');
  probe.imgs.forEach((i) => console.log('   ', JSON.stringify(i)));
  console.log('[pan] --- canvas ---');
  probe.canvases.forEach((i) => console.log('   ', JSON.stringify(i)));
  console.log('[pan] --- 疑似登录/二维码容器 ---');
  probe.loginish.slice(0, 25).forEach((i) => console.log('   ', JSON.stringify(i)));

  const vp = path.join(SHOTS, 'pan-viewport.png');
  await page.screenshot({ path: vp });
  console.log('[pan] 截图 ->', vp);

  const html = await page.content();
  fs.writeFileSync(path.join(ROOT, 'shots', 'pan-dom.html'), html, 'utf8');
  console.log('[pan] DOM  ->', path.join(ROOT, 'shots', 'pan-dom.html'), `(${html.length} 字节)`);

  await ctx.close();
  console.log('[pan] done');
})().catch((e) => {
  console.error('[pan] FAILED:', e && e.message);
  console.error(e && e.stack);
  process.exit(1);
});
