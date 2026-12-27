// 百度网盘 · 打开登录二维码并单独截取二维码图片
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';

const dumpPage = async (page, tag) => {
  const info = await page.evaluate(() => {
    const out = { url: location.href, title: document.title, cands: [] };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const consider = (el, kind) => {
      const b = box(el);
      if (b.w < 60 || b.h < 60) return;
      // 只要接近方形的，二维码基本是正方形
      const ratio = b.w / b.h;
      if (ratio < 0.7 || ratio > 1.4) return;
      const cls = (el.className || '').toString();
      const src = (el.getAttribute && (el.getAttribute('src') || '')) || '';
      const hint = /qr|Qr|QR/.test(cls + ' ' + el.id + ' ' + src) ? 'HINT' : '';
      out.cands.push({ kind, hint, cls: cls.slice(0, 70), id: el.id || '', src: src.slice(0, 60), box: b });
    };
    document.querySelectorAll('img').forEach((e) => consider(e, 'img'));
    document.querySelectorAll('canvas').forEach((e) => consider(e, 'canvas'));
    document.querySelectorAll('[class*=qrcode],[class*=QrCode],[class*=qr-code],[class*=pass-qr],[id*=qrcode],[id*=qr]').forEach((e) => consider(e, 'qrbox'));
    out.cands.sort((a, b) => (b.hint ? 1 : 0) - (a.hint ? 1 : 0) || b.box.w * b.box.h - a.box.w * a.box.h);
    return out;
  });

  console.log(`[qr] ===== page(${tag}) =====`);
  console.log('[qr] url   =', info.url);
  console.log('[qr] title =', info.title);
  info.cands.slice(0, 20).forEach((c) => console.log('   ', JSON.stringify(c)));

  const shot = path.join(SHOTS, `qr-${tag}.png`);
  await page.screenshot({ path: shot });
  console.log('[qr] 整页截图 ->', shot);
  return info;
};

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  let page = ctx.pages()[0] || (await ctx.newPage());
  const before = new Set(ctx.pages());

  console.log('[qr] goto pan.baidu.com ...');
  await page.goto('https://pan.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000);

  // 点「去登录」
  let clicked = false;
  for (const sel of [
    'button:has-text("去登录")',
    '.bd-login-button__wrapper',
    'text=去登录',
  ]) {
    try {
      const el = page.locator(sel).first();
      if (await el.count()) {
        await el.click({ timeout: 8000 });
        clicked = true;
        console.log('[qr] 已点击选择器:', sel);
        break;
      }
    } catch (e) {
      console.log('[qr] 选择器失败', sel, '->', e.message.split('\n')[0]);
    }
  }
  if (!clicked) console.log('[qr] !!! 没点到「去登录」');

  await page.waitForTimeout(7000);

  // 可能弹新标签页
  const all = ctx.pages();
  console.log('[qr] 当前页面数 =', all.length);
  let tag = 0;
  for (const p of all) {
    try {
      const info = await dumpPage(p, tag++);
      // 自动挑最可能的二维码并单独截图
      const best = info.cands.find((c) => c.hint) || info.cands[0];
      if (best && best.box.w >= 100) {
        const qrPath = path.join(SHOTS, 'qr-code.png');
        try {
          // 用坐标裁剪，避免选择器歧义
          await p.screenshot({
            path: qrPath,
            clip: { x: best.box.x, y: best.box.y, width: best.box.w, height: best.box.h },
          });
          console.log('[qr] 二维码裁剪 ->', qrPath, JSON.stringify(best.box), best.hint || '(无 HINT)');
        } catch (e) {
          console.log('[qr] 裁剪失败:', e.message.split('\n')[0]);
        }
      }
    } catch (e) {
      console.log('[qr] dump page 失败:', e.message.split('\n')[0]);
    }
  }

  await ctx.close();
  console.log('[qr] done');
})().catch((e) => {
  console.error('[qr] FAILED:', e && e.message);
  console.error(e && e.stack);
  process.exit(1);
});
