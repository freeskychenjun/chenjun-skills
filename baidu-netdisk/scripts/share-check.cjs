// 按需检查任意分享链接的可用性  node share-check.cjs <url> [提取码]
const path = require('path');
const { chromium } = require('./lib/pw.cjs');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[ck] ' + m);

const url = process.argv[2];
const pwd = process.argv[3] || '';
if (!url) { log('用法: node share-check.cjs <url> [提取码]'); process.exit(1); }

(async () => {
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try {
    const c = await b.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
    const p = await c.newPage();
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForTimeout(6000);
    log('落地 url = ' + p.url());
    log('落地 title = ' + await p.title());

    if (pwd) {
      const inp = p.locator('input[placeholder*=提取码], input[type=text]').first();
      if (await inp.count()) {
        await inp.click({ timeout: 8000 });
        await p.keyboard.type(pwd, { delay: 120 });
        await p.waitForTimeout(600);
        await p.keyboard.press('Enter');
        await p.waitForTimeout(10000);
      } else { log('（无提取码输入框）'); }
    }
    const text = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 260));
    log('最终 url   = ' + p.url());
    log('最终 title = ' + await p.title());
    log('页面文本   = ' + text);
    const dead = /分享已失效|链接不存在|已失效|不存在|来晚了/.test(text) || /error|404/.test(p.url());
    log('判定: ' + (dead ? '链接已失效/不存在' : (/\/share\/init/.test(p.url()) ? '仍在提取码页（码错或需码）' : '可访问')));
  } finally { await b.close(); }
})().catch((e) => { console.error('[ck] FAILED:', e && e.message); process.exit(1); });
