// 开发期专用：撤销分享（会读取 share-list.json 里的 shareid，或由参数指定）
// ⚠️ 这是清理我自己的测试产物用的，不属于 skill 的能力（skill 刻意不含删除/撤销命令）
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path'); const fs = require('fs');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[cx] ' + m);
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');

(async () => {
  const ids = process.argv.slice(2).filter((x) => /^\d+$/.test(x));
  if (!ids.length) {
    const f = path.join(os.homedir(), '.dsh', 'baidu-pan', 'share-list.json');
    if (fs.existsSync(f)) {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      (j.items || []).forEach((it) => { if (it.shareid) ids.push(String(it.shareid)); });
      log(`从 share-list.json 取到 ${ids.length} 个 shareid`);
    }
  }
  if (!ids.length) { log('没有可撤销的 shareid'); process.exit(1); }
  log('待撤销: ' + ids.join(', '));

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);

  const r = await page.evaluate(async (ids) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const res = await fetch('/share/cancel?' + q({ ...base, channel: 'chunlei', bdstoken: tok }), {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'shareid_list=[' + ids.join(',') + ']',
    });
    return { status: res.status, body: (await res.text()).slice(0, 300) };
  }, ids);
  log('撤销响应: ' + JSON.stringify(r));
  await ctx.close();
})().catch((e) => { console.error('[cx] FAILED:', e && e.message); process.exit(1); });
