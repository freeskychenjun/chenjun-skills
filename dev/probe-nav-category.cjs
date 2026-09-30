// 只读探测 v2：页内按文本找分类导航并点击，读 hash 与条目数
const { chromium } = require('./lib/pw.cjs');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[nav] ' + m);
const PROFILE = 'C:/Users/Administrator/.dsh/baidu-pan/browser-profile';

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);

  // 先把导航项的实际文本/类名打出来，别再猜选择器
  const dump = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('a[class*=cate], a[class*=sub-item], .wp-s-aside-nav__sub-item').forEach((e) => {
      const r = e.getBoundingClientRect();
      out.push({ tag: e.tagName, cls: (e.className || '').toString().slice(0, 70), txt: JSON.stringify((e.innerText || '').slice(0, 12)), w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out;
  });
  log(`找到 ${dump.length} 个候选导航项：`);
  dump.slice(0, 20).forEach((d) => log('   ' + JSON.stringify(d)));

  const names = ['图片', '文档', '视频', '种子', '音频', '其它'];
  for (const n of names) {
    const ok = await page.evaluate((n) => {
      const el = [...document.querySelectorAll('a,div,span')].find((e) => (e.innerText || '').trim() === n && e.getBoundingClientRect().height > 10 && e.getBoundingClientRect().height < 60);
      if (!el) return false;
      el.click();
      return true;
    }, n);
    if (!ok) { log(`${n}: 页内未找到可点元素`); continue; }
    await page.waitForTimeout(6500);
    const info = await page.evaluate(() => ({ hash: location.hash, count: document.querySelectorAll('[class*=file-name]').length }));
    log(`${n} → hash=${info.hash}  条目数=${info.count}`);
  }

  await ctx.close();
})().catch((e) => { console.error('[nav] FAILED:', e && e.message); process.exit(1); });
