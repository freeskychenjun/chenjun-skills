// 链路自检：不碰百度，只验证 playwright-core + chromium 能跑起来
const path = require('path');
const { chromium, PW_PATH } = require('./lib/pw.cjs');

const ROOT = __dirname;

(async () => {
  console.log('[probe] playwright-core =', PW_PATH);
  console.log('[probe] chromium executablePath =', chromium.executablePath());

  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  console.log('[probe] launched, version =', browser.version());

  const page = await browser.newPage();
  const resp = await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  console.log('[probe] status =', resp && resp.status());
  console.log('[probe] title  =', await page.title());

  const shot = path.join(ROOT, 'shots', 'probe.png');
  await page.screenshot({ path: shot });
  console.log('[probe] screenshot ->', shot);

  await browser.close();
  console.log('[probe] OK');
})().catch((e) => {
  console.error('[probe] FAILED:', e && e.message);
  console.error(e && e.stack);
  process.exit(1);
});
