// 百度网盘 · 上传入口侦察（无副作用：只探测，不点上传）
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[up] ' + m);

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) { log('!! 未登录'); await ctx.close(); process.exit(3); }

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);
  log('页面 = ' + page.url());

  // 1) 页面上有几个 file input？
  const inputs = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('input[type=file]').forEach((e, i) => {
      const r = e.getBoundingClientRect();
      out.push({
        i, id: e.id || '', name: e.name || '', cls: (e.className || '').toString().slice(0, 60),
        multiple: e.multiple, accept: e.accept || '', webkitdirectory: !!e.webkitdirectory,
        visible: r.width > 0 && r.height > 0,
        disabled: e.disabled,
        parentCls: (e.parentElement && e.parentElement.className || '').toString().slice(0, 60),
      });
    });
    return out;
  });
  log(`input[type=file] 数量 = ${inputs.length}`);
  inputs.forEach((e) => log('   ' + JSON.stringify(e)));

  // 2) 「上传」相关可见元素
  const ups = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('button,a,div,span,li').forEach((e) => {
      const t = (e.innerText || '').trim();
      if (!t || t.length > 10) return;
      if (!/上传/.test(t)) return;
      const r = e.getBoundingClientRect();
      out.push({ tag: e.tagName, cls: (e.className || '').toString().slice(0, 70), txt: t, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out;
  });
  log('含「上传」的元素:');
  ups.slice(0, 15).forEach((e) => log('   ' + JSON.stringify(e)));

  // 3) 根目录现有文件名（用于上传前查重）
  const before = await page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    return { errno: j.errno, count: (j.list || []).length, names: (j.list || []).map((f) => f.server_filename) };
  });
  log(`根目录 /api/list errno=${before.errno} 共 ${before.count} 项`);
  log('   ' + JSON.stringify(before.names));

  await page.screenshot({ path: path.join(SHOTS, 'up-recon.png'), timeout: 20000 }).catch(() => {});
  log('截图 -> shots/up-recon.png');

  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('[up] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
