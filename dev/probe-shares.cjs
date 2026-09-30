// 只读侦察：/share/record 的完整字段与 status/有效期分布
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[sr] ' + m);
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);

  const r = await page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1, channel: 'chunlei' };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/share/record?' + q({ ...base, bdstoken: tok, num: 100, page: 1, order: 'ctime', desc: 1, is_batch: 1 }), { credentials: 'include' })).json();
    const L = j.list || [];
    const keys = L.length ? Object.keys(L[0]) : [];
    const byStatus = {}, byType = {};
    L.forEach((x) => {
      byStatus[x.status] = (byStatus[x.status] || 0) + 1;
      byType[x.oriExpiredType] = (byType[x.oriExpiredType] || 0) + 1;
    });
    const now = Math.floor(Date.now() / 1000);
    const expired = L.filter((x) => x.lastExpireTime && x.lastExpireTime < now).length;
    return {
      errno: j.errno, count: j.count, got: L.length, keys,
      byStatus, byType, expired,
      sample: L.slice(0, 3),
      soon: L.filter((x) => x.lastExpireTime && x.lastExpireTime > now && x.lastExpireTime - now < 7 * 86400)
        .map((x) => ({ name: x.name, shorturl: x.shorturl, lastExpireTime: x.lastExpireTime, status: x.status })),
    };
  });

  log(`errno=${r.errno} · 服务端 count=${r.count} · 本次取回 ${r.got} 条`);
  log('字段列表: ' + JSON.stringify(r.keys));
  log('status 分布: ' + JSON.stringify(r.byStatus));
  log('oriExpiredType 分布: ' + JSON.stringify(r.byType));
  log('已过期条数(按 lastExpireTime 判断): ' + r.expired);
  log('--- 前 3 条完整记录 ---');
  r.sample.forEach((s) => log('   ' + JSON.stringify(s)));
  log('--- 7 天内将过期 ---');
  r.soon.slice(0, 10).forEach((s) => log('   ' + JSON.stringify(s)));

  await ctx.close();
})().catch((e) => { console.error('[sr] FAILED:', e && e.message); process.exit(1); });
