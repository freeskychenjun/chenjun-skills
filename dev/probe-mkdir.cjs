// 只写一处：验证用 /api/create?isdir=1 建目录是否可用（含多级）
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[mk] ' + m);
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
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const mk = async (p) => {
      const body = new URLSearchParams({ path: p, isdir: '1', rtype: '1', bdstoken: tok, channel: 'chunlei', app_id: '250528', web: '1', clienttype: '0' }).toString();
      const res = await fetch('/api/create?' + q({ bdstoken: tok, app_id: 250528, web: 1, clienttype: 0, channel: 'chunlei' }), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
      });
      return { status: res.status, raw: (await res.text()).slice(0, 300) };
    };
    const list = async (dir) => {
      const j = await (await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '200', bdstoken: tok }), { credentials: 'include' })).json();
      return { errno: j.errno, names: (j.list || []).map((f) => f.server_filename + (f.isdir ? '/' : '')) };
    };
    const out = {};
    out.mk1 = await mk('/__dsh_mkdir_test__');
    out.list1 = await list('/');
    out.mk2 = await mk('/__dsh_mkdir_test__/a/b');       // 多级：父目录已存在
    out.list2 = await list('/__dsh_mkdir_test__');
    out.list3 = await list('/__dsh_mkdir_test__/a');
    out.mkDup = await mk('/__dsh_mkdir_test__');          // 重复创建，看 errno
    out.mkSkip = await mk('/__dsh_mkdir_test__/x/y/z');   // 父目录不存在，看是否自动建
    out.list4 = await list('/__dsh_mkdir_test__');
    return out;
  });

  log('建 /__dsh_mkdir_test__ → ' + JSON.stringify(r.mk1));
  log('根目录: ' + JSON.stringify(r.list1.names.filter((n) => n.includes('mkdir'))));
  log('建 /__dsh_mkdir_test__/a/b（父已存在）→ ' + JSON.stringify(r.mk2));
  log('  /__dsh_mkdir_test__ 内容: ' + JSON.stringify(r.list2.names));
  log('  /__dsh_mkdir_test__/a 内容: ' + JSON.stringify(r.list3.names));
  log('重复建同名 → ' + JSON.stringify(r.mkDup));
  log('建 /__dsh_mkdir_test__/x/y/z（父不存在）→ ' + JSON.stringify(r.mkSkip));
  log('  /__dsh_mkdir_test__ 内容: ' + JSON.stringify(r.list4.names));

  await ctx.close();
})().catch((e) => { console.error('[mk] FAILED:', e && e.message); process.exit(1); });
