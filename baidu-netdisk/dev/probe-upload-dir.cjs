// 探针：用 webkitdirectory input 上传整个目录，看百度是否保持结构、是否自动建目录
const { chromium } = require('../skill/scripts/lib/pw.cjs');
const os = require('os'); const path = require('path');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[upd] ' + m);
const PROFILE = path.join(os.homedir(), '.dsh', 'baidu-pan', 'browser-profile');
const LOCAL = process.argv[2];
if (!LOCAL) { log('用法: node probe-upload-dir.cjs <本地目录>'); process.exit(1); }

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  const reqs = [];
  ctx.on('request', (r) => {
    const u = r.url();
    if (/precreate|superfile2|rapidupload|\/api\/create/i.test(u)) {
      reqs.push(r.method() + ' ' + u.replace(/[?&](bdstoken|sign)=[^&]*/g, '&$1=***').slice(0, 150));
    }
  });

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(10000);

  const listDir = async (dir) => page.evaluate(async (dir) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    return { errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, path: f.path, size: f.size, isdir: !!f.isdir })) };
  }, dir);

  const before = await listDir('/');
  log(`上传前根目录 ${before.list.length} 项`);

  const input = page.locator('input[type=file][webkitdirectory]').first();
  const n = await input.count();
  log(`webkitdirectory input 数量 = ${n}`);
  if (!n) { log('!! 未找到'); await ctx.close(); process.exit(4); }

  log(`注入目录: ${LOCAL}`);
  try {
    await input.setInputFiles(LOCAL);
    log('  setInputFiles(目录) 已提交');
  } catch (e) { log('!! setInputFiles 失败: ' + e.message.split('\n')[0]); await ctx.close(); process.exit(5); }

  // 轮询远端结构
  const t0 = Date.now();
  let seen = null;
  while (Date.now() - t0 < 90000) {
    await page.waitForTimeout(4000);
    const root = await listDir('/');
    const top = root.list.find((f) => f.isdir && f.name.includes('_upload_test_'));
    const loose = root.list.filter((f) => !f.isdir && /root\.txt|b\.txt|c\.txt|d\.bin/.test(f.name));
    const dt = Math.round((Date.now() - t0) / 1000);
    log(`  [${dt}s] 根目录 ${root.list.length} 项 · 顶层测试文件夹=${top ? top.name : '无'} · 散落在根的文件=${loose.length}`);
    if (top || loose.length) { seen = { root, top, loose }; if (dt > 20) break; }
  }

  log('--- 最终远端结构 ---');
  const root = await listDir('/');
  const top = root.list.filter((f) => f.isdir && f.name.includes('_upload_test_'));
  log('顶层: ' + JSON.stringify(top.map((f) => f.path)));
  for (const d of top) {
    const walk = async (p, depth) => {
      if (depth > 3) return;
      const s = await listDir(p);
      s.list.forEach((f) => {
        log(`${'  '.repeat(depth + 1)}${f.isdir ? '[D]' : '   '} ${f.path}  ${f.isdir ? '' : f.size + 'B'}`);
      });
      for (const sd of s.list.filter((x) => x.isdir)) await walk(sd.path, depth + 1);
    };
    await walk(d.path, 0);
  }
  log('散落在根目录的测试文件: ' + JSON.stringify(root.list.filter((f) => !f.isdir && /root\.txt|b\.txt|c\.txt|d\.bin/.test(f.name)).map((f) => f.name)));

  log('--- 捕获的上传接口（去重）---');
  [...new Set(reqs)].slice(0, 12).forEach((r) => log('   ' + r));

  await ctx.close();
})().catch((e) => { console.error('[upd] FAILED:', e && e.message); process.exit(1); });
