// 开发期清理：删除我在测试中创建的远端目录。
// ⚠️ 安全设计：白名单**硬匹配**——路径必须与下面 ALLOW 列表逐字相等才删，
//    绝不做前缀/通配匹配（避免误删用户真实文件）。执行前后都打印核对。
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[cl] ' + m);
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');

const ALLOW = [
  '/_upload_test_',
  '/_upload_test2_',
  '/__dsh_mkdir_test__',
  '/__dsh_mkdir_test___20260930_083449',
  '/__dsh_updir_test__',
];

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);

  const r = await page.evaluate(async (allow) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const root = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    const present = (root.list || []).map((f) => f.path);
    // 只有「在允许列表里」且「确实存在于根目录」的才删
    const toDelete = allow.filter((p) => present.includes(p));
    const skipped = allow.filter((p) => !present.includes(p));
    if (!toDelete.length) return { deleted: [], skipped, raw: '(无需删除)' };
    const res = await fetch('/api/filemanager?' + q({ ...base, opera: 'delete', async: '2', onnest: 'fail', channel: 'chunlei', bdstoken: tok }), {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'filelist=' + encodeURIComponent(JSON.stringify(toDelete)),
    });
    return { deleted: toDelete, skipped, status: res.status, raw: (await res.text()).slice(0, 300) };
  }, ALLOW);

  log('将删除（白名单命中且确实存在）: ' + JSON.stringify(r.deleted));
  log('不存在、跳过: ' + JSON.stringify(r.skipped));
  log('删除接口响应: ' + (r.raw || ''));
  await ctx.close();
})().catch((e) => { console.error('[cl] FAILED:', e && e.message); process.exit(1); });
