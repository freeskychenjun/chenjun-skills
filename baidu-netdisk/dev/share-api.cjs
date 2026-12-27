// 百度网盘 · 创建分享链接（走 /share/set 内部接口）+ 匿名访客验证
// 用法: node share-api.cjs <文件关键词> [有效期 1|7|30|365|0] [提取码(留空=自动生成)]
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const KW = process.argv[2] || 'IP收敛';
const PERIOD = process.argv[3] || '7';
const PWD_ARG = process.argv[4] || '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[sh] ' + m);

const rndPwd = () => {
  const A = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
};

(async () => {
  const pwd = PWD_ARG || rndPwd();
  log(`参数: 关键词=${KW} 有效期=${PERIOD}(${PERIOD === '0' ? '永久' : PERIOD + '天'}) 提取码=${pwd}`);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) { log('!! 未登录'); await ctx.close(); process.exit(3); }

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);

  // 1) 取 fs_id
  const info = await page.evaluate(async (kw) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    const hit = (j.list || []).find((f) => (f.server_filename || '').includes(kw));
    return { tok, hit: hit ? { fs_id: hit.fs_id, name: hit.server_filename, size: hit.size, path: hit.path } : null };
  }, KW);
  if (!info.hit) { log('!! 未找到文件: ' + KW); await ctx.close(); process.exit(4); }
  log(`目标: ${info.hit.name} · fs_id=${info.hit.fs_id} · ${info.hit.size} 字节`);

  // 2) 创建分享
  log('调用 POST /share/set …');
  const res = await page.evaluate(async ({ tok, fsid, period, pwd }) => {
    const q = new URLSearchParams({ clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok }).toString();
    const body = new URLSearchParams({
      fid_list: JSON.stringify([fsid]),
      period: String(period),
      pwd,
      channel: 'chunlei',
      schannel: '4',
    }).toString();
    const r = await fetch('/share/set?' + q, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const t = await r.text();
    return { status: r.status, raw: t.slice(0, 800) };
  }, { tok: info.tok, fsid: info.hit.fs_id, period: PERIOD, pwd });

  log('HTTP ' + res.status);
  log('响应: ' + res.raw);

  let j = null;
  try { j = JSON.parse(res.raw); } catch {}
  const link = j && (j.link || (j.shorturl ? 'https://pan.baidu.com/s/' + j.shorturl : ''));
  const gotPwd = (j && j.pwd) || pwd;

  await ctx.close();

  if (!j || j.errno !== 0 || !link) {
    log('!! 创建失败' + (j ? ` errno=${j.errno} show_msg=${j.show_msg || ''}` : '（响应非 JSON）'));
    process.exit(5);
  }
  log(`✔ 已创建: ${link} · 提取码 ${gotPwd}`);

  // 3) 匿名访客验证（全新上下文，无 cookie）
  log('=== 匿名访客验证 ===');
  const anon = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  const actx = await anon.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
  const ap = await actx.newPage();
  await ap.goto(link, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await ap.waitForTimeout(6000);

  const before = await ap.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 300));
  log('进入分享页: ' + ap.url());
  log('页面文本(填码前): ' + before);

  // 填提取码
  let filled = false;
  for (const sel of ['input[placeholder*=提取码]', 'input[type=text]', 'input']) {
    const inp = ap.locator(sel).first();
    if (await inp.count()) {
      try { await inp.fill(gotPwd, { timeout: 4000 }); filled = true; log('已填入提取码 (' + sel + ')'); break; } catch {}
    }
  }
  if (filled) {
    const go = ap.locator('button,a,div').filter({ hasText: /提取文件|提交|确定|提取/ }).first();
    if (await go.count()) { await go.click({ timeout: 8000 }).catch(() => {}); log('已点击「提取文件」'); }
    await ap.waitForTimeout(8000);
  }

  const after = await ap.evaluate(() => ({ url: location.href, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 500) }));
  log('填码后 url: ' + after.url);
  log('填码后文本: ' + after.text);

  const ok = after.text.includes('IP收敛') || after.text.includes('关于开展');
  log('匿名访客可见文件名 = ' + ok);
  await ap.screenshot({ path: path.join(SHOTS, 'share-anon-verify.png'), timeout: 20000 }).catch(() => {});
  await anon.close();

  fs.writeFileSync(path.join(ROOT, 'share-result.json'),
    JSON.stringify({ name: info.hit.name, url: link, pwd: gotPwd, period: PERIOD, anonVerified: ok, createdAt: new Date().toISOString() }, null, 2), 'utf8');
  log('结果 -> share-result.json');

  if (ok) { log(`✔✔ 分享验证通过: ${link}  提取码: ${gotPwd}`); process.exit(0); }
  log('!! 匿名访客看不到文件名 —— 分享可能未真正生效'); process.exit(8);
})().catch((e) => { console.error('[sh] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
