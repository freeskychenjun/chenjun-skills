// 百度网盘 · 上传并独立验证
// 验证原则：不信 UI 的"上传完成"，以 /api/list 里出现同名且 size 一致为准。
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[up] ' + m);

const LOCAL = process.argv[2];
if (!LOCAL) { log('用法: node up-upload.cjs <本地文件绝对路径>'); process.exit(1); }
if (!fs.existsSync(LOCAL)) { log('!! 本地文件不存在: ' + LOCAL); process.exit(2); }
const localSize = fs.statSync(LOCAL).size;
const baseName = path.basename(LOCAL);
log(`本地文件: ${LOCAL}`);
log(`  名称=${baseName} 大小=${localSize}`);

const listRoot = async (page) =>
  page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    return { errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, size: f.size, fs_id: f.fs_id, isdir: f.isdir })) };
  });

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) { log('!! 未登录'); await ctx.close(); process.exit(3); }

  // 抓上传相关请求，留档备查
  const upReqs = [];
  ctx.on('request', (r) => {
    const u = r.url();
    if (/precreate|superfile2|upload|create|apidoc/i.test(u) && /baidu\.com/.test(u)) {
      upReqs.push(r.method() + ' ' + u.replace(/[?&](sign|access_token|bdstoken)=[^&]*/g, '&$1=***').slice(0, 220));
    }
  });

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);
  log('页面 = ' + page.url());

  // 上传前：查重
  const before = await listRoot(page);
  log(`上传前根目录 errno=${before.errno} 共 ${before.list.length} 项`);
  const clash = before.list.find((f) => f.name === baseName);
  if (clash) log(`!! 已存在同名条目: ${JSON.stringify(clash)} —— 百度可能生成"xxx(1).pdf"而非覆盖`);

  // 定位上传 input（第 0 个：可见、accept=*/*）
  const input = page.locator('input[type=file][name=html5uploader]').first();
  const cnt = await input.count();
  log(`找到上传 input 数量 = ${cnt}`);
  if (!cnt) { log('!! 未找到上传 input'); await ctx.close(); process.exit(4); }

  log('注入文件 …');
  await input.setInputFiles(LOCAL);
  log('  已 setInputFiles');

  // 轮询 /api/list 等待文件出现且 size 一致
  const t0 = Date.now();
  let ok = null;
  let lastSeen = null;
  while (Date.now() - t0 < 120000) {
    await page.waitForTimeout(3000);
    let cur;
    try { cur = await listRoot(page); } catch (e) { log('  查询失败: ' + e.message.split('\n')[0]); continue; }
    const hit = cur.list.find((f) => f.name === baseName) || cur.list.find((f) => f.name.includes(baseName.replace(/\.pdf$/i, '')));
    if (hit) {
      lastSeen = hit;
      const dt = Math.round((Date.now() - t0) / 1000);
      log(`  [${dt}s] 已出现: ${hit.name} size=${hit.size} (期望 ${localSize}) 一致=${hit.size === localSize}`);
      if (hit.size === localSize) { ok = hit; break; }
    } else {
      const dt = Math.round((Date.now() - t0) / 1000);
      if (dt % 12 < 3) log(`  [${dt}s] 尚未出现…`);
    }
  }

  // 界面状态留档
  const panel = await page.evaluate(() => {
    const el = document.querySelector('[class*=upload-dialog],[class*=transfer],[class*=nd-upload]');
    return el ? (el.innerText || '').replace(/\s+/g, ' ').slice(0, 300) : '(无上传面板)';
  });
  log('上传面板文本: ' + panel);
  await page.screenshot({ path: path.join(SHOTS, 'up-after.png'), timeout: 20000 }).catch(() => {});

  log('--- 捕获的上传相关请求（去重） ---');
  [...new Set(upReqs)].slice(0, 20).forEach((r) => log('  ' + r));

  if (ok) {
    log(`✔✔ 上传验证通过: ${ok.name} · ${ok.size} 字节 · fs_id=${ok.fs_id}`);
  } else if (lastSeen) {
    log(`!! 文件出现了但大小不符: 网盘 ${lastSeen.size} vs 本地 ${localSize}`);
  } else {
    log('!! 120 秒内 /api/list 未见该文件');
  }

  await ctx.close();
  process.exit(ok ? 0 : 6);
})().catch((e) => { console.error('[up] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
