// 只读：打印远端目录树（含大小），用于校验批量操作结果
// 用法: node tree.cjs <远端目录> [最大深度]
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');
const ROOTDIR = process.argv[2] || '/';
const MAXD = Number(process.argv[3] || 4);

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);

  const listDir = async (dir) => page.evaluate(async (dir) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    return { errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, path: f.path, size: f.size, isdir: !!f.isdir })) };
  }, dir);

  const walk = async (dir, depth) => {
    const s = await listDir(dir);
    if (s.errno !== 0) { console.log(`${'  '.repeat(depth)}!! errno=${s.errno} ${dir}`); return; }
    for (const f of s.list) {
      console.log(`${'  '.repeat(depth)}${f.isdir ? '[D]' : '   '} ${f.name}${f.isdir ? '' : '  ' + f.size + 'B'}`);
      if (f.isdir && depth < MAXD) await walk(f.path, depth + 1);
    }
  };

  console.log(`=== tree ${ROOTDIR} ===`);
  await walk(ROOTDIR, 0);
  await ctx.close();
})().catch((e) => { console.error('FAILED:', e && e.message); process.exit(1); });
