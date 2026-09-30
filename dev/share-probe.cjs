// 百度网盘 · 分享：先探端点（不创建），再创建，最后匿名验证
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const KW = process.argv[2] || 'IP收敛';
const PERIOD = process.argv[3] || '7';      // 1 / 7 / 30 / 365 / 0(永久)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[sh] ' + m);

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

  // ---------- 1. 取 bdstoken + fs_id ----------
  const info = await page.evaluate(async (kw) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    const hit = (j.list || []).find((f) => (f.server_filename || '').includes(kw));
    return { tok, hit: hit ? { fs_id: hit.fs_id, name: hit.server_filename, size: hit.size } : null };
  }, KW);
  if (!info.hit) { log('!! 未找到文件'); await ctx.close(); process.exit(4); }
  log(`目标: ${info.hit.name} fs_id=${info.hit.fs_id}`);

  // ---------- 2. 空 fid_list 探测端点（不会创建任何分享） ----------
  log('--- 端点探测（fid_list 为空，不产生分享）---');
  const probe = await page.evaluate(async (tok) => {
    const base = { clienttype: 0, app_id: 250528, web: 1, channel: 'chunlei', bdstoken: tok };
    const body = new URLSearchParams({ fid_list: '[]', period: '7', pwd: '', channel: 'chunlei' }).toString();
    const out = [];
    for (const ep of ['/api/share/set', '/share/set', '/api/share/pset']) {
      try {
        const r = await fetch(ep + '?' + new URLSearchParams(base).toString(), {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        const t = await r.text();
        out.push({ ep, status: r.status, ct: r.headers.get('content-type'), body: t.slice(0, 220) });
      } catch (e) { out.push({ ep, error: e.message }); }
    }
    return out;
  }, info.tok);
  probe.forEach((p) => log('   ' + JSON.stringify(p)));

  await ctx.close();
  log('（探测结束，未创建分享）');
  process.exit(0);
})().catch((e) => { console.error('[sh] FAILED:', e && e.message); process.exit(1); });
