// 批量操作 · 只读侦察
// 1) 递归列举目录树（靠 /api/list?dir= 逐层走）
// 2) 找一个小目录作为 download-dir 的实测目标
// 3) 确认上传用的 4 个 input[type=file] 及 webkitdirectory 属性
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[rc] ' + m);
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(10000);

  const r = await page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const list = async (dir) => {
      const j = await (await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
      return { errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, path: f.path, size: f.size, isdir: !!f.isdir })) };
    };
    const out = { root: null, work: null, subdirs: [], inputs: [] };
    out.root = await list('/');
    out.work = await list('/4-工作');
    for (const d of (out.work.list || []).filter((x) => x.isdir).slice(0, 8)) {
      const s = await list(d.path);
      const files = s.list.filter((f) => !f.isdir);
      out.subdirs.push({
        path: d.path,
        errno: s.errno,
        files: files.length,
        subdirs: s.list.filter((f) => f.isdir).length,
        totalMB: +(files.reduce((a, f) => a + (f.size || 0), 0) / 1048576).toFixed(2),
        sample: files.slice(0, 3).map((f) => f.name),
      });
    }
    document.querySelectorAll('input[type=file]').forEach((e, i) => {
      out.inputs.push({ i, name: e.name, multiple: e.multiple, webkitdirectory: !!e.webkitdirectory, accept: e.accept || '', visible: e.getBoundingClientRect().width > 0 });
    });
    return out;
  });

  log(`根目录 errno=${r.root.errno} 共 ${r.root.list.length} 项`);
  log(`/4-工作 errno=${r.work.errno} 共 ${r.work.list.length} 项`);
  log('--- /4-工作 下的子目录（找小目标做实测）---');
  r.subdirs.forEach((d) => log(`   ${d.path}\n      文件 ${d.files} · 子目录 ${d.subdirs} · ${d.totalMB} MB · 例: ${JSON.stringify(d.sample)}`));
  log('--- 上传 input ---');
  r.inputs.forEach((i) => log('   ' + JSON.stringify(i)));

  await ctx.close();
})().catch((e) => { console.error('[rc] FAILED:', e && e.message); process.exit(1); });
