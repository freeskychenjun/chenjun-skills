// 百度网盘 · 分享对话框侦察（只打开对话框看结构，不创建分享）
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const KW = process.argv[2] || 'IP收敛';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[sh] ' + m);

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  const shareReqs = [];
  ctx.on('request', (r) => {
    if (/\/api\/share|\/share\//.test(r.url())) shareReqs.push(r.method() + ' ' + r.url().slice(0, 250));
  });

  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) { log('!! 未登录'); await ctx.close(); process.exit(3); }

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);
  log('页面 = ' + page.url());

  const nameLoc = page.locator('[class*=file-name]', { hasText: KW }).first();
  if (!(await nameLoc.count())) { log('!! 未找到目标文件行: ' + KW); await ctx.close(); process.exit(4); }
  log('已定位文件行');

  log('右键 → 分享');
  await nameLoc.click({ button: 'right', timeout: 15000 });
  await page.waitForTimeout(2500);

  const menu = page.locator('.wp-s-ctx-menu__item-text, .wp-s-ctx-menu__item').filter({ hasText: /^分享$/ }).first();
  if (!(await menu.count())) {
    log('!! 右键菜单无「分享」。列出所有可见菜单项：');
    const items = await page.evaluate(() => [...document.querySelectorAll('.wp-s-ctx-menu__item-text')].map((e) => (e.innerText || '').trim()));
    log('   ' + JSON.stringify(items));
    await page.keyboard.press('Escape').catch(() => {});
    await ctx.close(); process.exit(5);
  }
  await menu.click({ timeout: 10000 });
  await page.waitForTimeout(4000);
  log('已点击「分享」，对话框应已弹出');

  // 找对话框容器
  const dlg = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('[class*=dialog],[class*=modal],[role=dialog],[class*=share]')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 200 && r.height > 100; });
    const info = cands.slice(0, 6).map((e) => {
      const r = e.getBoundingClientRect();
      return { tag: e.tagName, cls: (e.className || '').toString().slice(0, 80), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), txt: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 300) };
    });
    // 可交互元素
    const ctrls = [];
    document.querySelectorAll('button,input,select,textarea,a,li,span,div').forEach((e) => {
      const r = e.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return;
      const t = (e.innerText || '').trim();
      const tag = e.tagName;
      const isCtrl = tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || (tag === 'A' && t);
      const looksOption = /有效期|永久|天|提取码|链接|分享|复制|取消|创建/.test(t) && t.length <= 14;
      if (!isCtrl && !looksOption) return;
      ctrls.push({ tag, type: e.type || '', cls: (e.className || '').toString().slice(0, 55), txt: t.slice(0, 30), val: (e.value || '').slice(0, 20), checked: e.checked, x: Math.round(r.x), y: Math.round(r.y) });
    });
    return { dialogs: info, ctrls: ctrls.slice(0, 60) };
  });

  log('--- 可能的对话框容器 ---');
  dlg.dialogs.forEach((d) => log('   ' + JSON.stringify(d)));
  log('--- 可见控件/选项 ---');
  dlg.ctrls.forEach((c) => log('   ' + JSON.stringify(c)));

  await page.screenshot({ path: path.join(SHOTS, 'share-dialog.png'), timeout: 20000 }).catch(() => {});
  log('截图 -> shots/share-dialog.png');

  log('--- 分享相关请求 ---');
  if (shareReqs.length) [...new Set(shareReqs)].forEach((r) => log('   ' + r)); else log('   (无)');

  log('（侦察结束，未创建分享）');
  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('[sh] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
