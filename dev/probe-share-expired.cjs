// 只读：对比「已过期」与「正常」分享记录的字段差异，找出可靠的失效判据
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[ex] ' + m);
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
    const tok = tv.result.bdstoken;
    const j = await (await fetch('/share/record?' + q({ ...base, bdstoken: tok, num: 100, page: 1, order: 'ctime', desc: 1, is_batch: 1 }), { credentials: 'include' })).json();
    const L = j.list || [];
    const isExpiredByPath = (x) => (x.typicalPath || '').includes('分享已过期');
    const norm = L.filter((x) => !isExpiredByPath(x));
    const exp = L.filter(isExpiredByPath);
    // 统计两组在各字段上的差异
    const diff = {};
    if (norm[0] && exp[0]) {
      for (const k of Object.keys(norm[0])) {
        const a = [...new Set(norm.map((x) => JSON.stringify(x[k])))];
        const b = [...new Set(exp.map((x) => JSON.stringify(x[k])))];
        if (JSON.stringify(a) !== JSON.stringify(b)) diff[k] = { normal: a.slice(0, 4), expired: b.slice(0, 4) };
      }
    }
    return {
      total: L.length, normCount: norm.length, expCount: exp.length,
      diff,
      expiredSample: exp.slice(0, 2),
      normalSample: norm.slice(0, 1),
    };
  });

  log(`总计 ${r.total} · 正常 ${r.normCount} · typicalPath 含「分享已过期」${r.expCount}`);
  log('--- 两组有差异的字段 ---');
  Object.entries(r.diff).forEach(([k, v]) => log(`  ${k}: 正常=${JSON.stringify(v.normal)}  已过期=${JSON.stringify(v.expired)}`));
  log('--- 已过期样本（完整）---');
  r.expiredSample.forEach((x) => log('   ' + JSON.stringify(x)));
  log('--- 正常样本（完整）---');
  r.normalSample.forEach((x) => log('   ' + JSON.stringify(x)));

  await ctx.close();
})().catch((e) => { console.error('[ex] FAILED:', e && e.message); process.exit(1); });
