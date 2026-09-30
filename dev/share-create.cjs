// 百度网盘 · 创建分享链接并用匿名访客验证
// 有效期默认取 UI 的 365 天，这里显式改为较短时效；创建后以无 cookie 的全新上下文验证链接真的可用。
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const KW = process.argv[2] || 'IP收敛';
const DAYS = process.argv[3] || '7天';       // 1天 / 7天 / 30天 / 365天 / 永久有效
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[sh] ' + m);

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://pan.baidu.com' }).catch(() => {});
  const page = ctx.pages()[0] || (await ctx.newPage());

  const reqs = [];
  ctx.on('request', (r) => {
    const u = r.url();
    if (/share|shorturl|surl|set/i.test(u) && /baidu\.com/.test(u) && !/analytics|ztbox|static|\.js|\.css|\.png/.test(u)) {
      reqs.push(r.method() + ' ' + u.replace(/[?&](sign|bdstoken|access_token|pwd)=[^&]*/g, '&$1=***').slice(0, 240));
    }
  });

  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) { log('!! 未登录'); await ctx.close(); process.exit(3); }

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);

  const nameLoc = page.locator('[class*=file-name]', { hasText: KW }).first();
  if (!(await nameLoc.count())) { log('!! 未找到文件: ' + KW); await ctx.close(); process.exit(4); }

  log('右键 → 分享');
  await nameLoc.click({ button: 'right', timeout: 15000 });
  await page.waitForTimeout(2500);
  const menu = page.locator('.wp-s-ctx-menu__item-text, .wp-s-ctx-menu__item').filter({ hasText: /^分享$/ }).first();
  if (!(await menu.count())) { log('!! 菜单无「分享」'); await ctx.close(); process.exit(5); }
  await menu.click({ timeout: 10000 });
  await page.waitForTimeout(4000);

  const dlg = page.locator('.share-dialog-warp, .wp-s-share-hoc__dialog').first();
  log('对话框出现 = ' + (await dlg.count() > 0));

  // 显式设置有效期
  log(`设置有效期 = ${DAYS}`);
  const radio = page.locator('.share-dialog-warp .u-radio-button__inner').filter({ hasText: new RegExp('^' + DAYS + '$') }).first();
  if (await radio.count()) { await radio.click({ timeout: 8000 }); log('  已点击'); }
  else { log('  !! 未找到该有效期选项，沿用默认'); }
  await page.waitForTimeout(1200);

  // 记录点击前的选项状态
  const chosen = await page.evaluate(() => {
    const out = {};
    document.querySelectorAll('.share-dialog-warp .u-radio-button').forEach((e) => {
      const t = (e.innerText || '').trim();
      if (e.className.includes('is-active')) out.active = t;
    });
    return out;
  });
  log('当前选中的单选项 = ' + JSON.stringify(chosen));

  log('点击「复制链接」（此动作即创建分享）…');
  const btn = page.locator('.share-dialog-warp button, .share-dialog-warp a').filter({ hasText: /复制链接|创建链接|创建分享/ }).first();
  if (!(await btn.count())) { log('!! 未找到创建/复制按钮'); await ctx.close(); process.exit(6); }
  await btn.click({ timeout: 10000 });
  await page.waitForTimeout(6000);

  // 提取链接与提取码：DOM + 剪贴板
  const extract = await page.evaluate(async () => {
    const txt = (document.querySelector('.share-dialog-warp')?.innerText || '') + '\n' + document.body.innerText;
    const links = [...new Set((txt.match(/https?:\/\/pan\.baidu\.com\/s\/[A-Za-z0-9_\-]+/g) || []))];
    const pwds = [...new Set((txt.match(/(?:提取码|密码)\s*[:：]?\s*([A-Za-z0-9]{4})/g) || []))];
    const inputs = [...document.querySelectorAll('.share-dialog-warp input')].map((e) => e.value).filter(Boolean);
    let clip = '';
    try { clip = await navigator.clipboard.readText(); } catch (e) { clip = '(读取失败: ' + e.message + ')'; }
    return { links, pwds, inputs, clip: (clip || '').slice(0, 300), dlgText: txt.replace(/\s+/g, ' ').slice(0, 600) };
  });
  log('--- 提取结果 ---');
  log('链接: ' + JSON.stringify(extract.links));
  log('提取码候选: ' + JSON.stringify(extract.pwds));
  log('对话框内 input 值: ' + JSON.stringify(extract.inputs));
  log('剪贴板: ' + JSON.stringify(extract.clip));
  log('对话框文本: ' + extract.dlgText);

  await page.screenshot({ path: path.join(SHOTS, 'share-created.png'), timeout: 20000 }).catch(() => {});

  // 从剪贴板或 DOM 里解析出链接与提取码
  let shareUrl = extract.links[0] || '';
  let pwd = '';
  const cm = extract.clip.match(/https?:\/\/pan\.baidu\.com\/s\/[A-Za-z0-9_\-]+/);
  if (!shareUrl && cm) shareUrl = cm[0];
  const cp = extract.clip.match(/(?:提取码|密码)\s*[:：]?\s*([A-Za-z0-9]{4})/);
  if (cp) pwd = cp[1];
  if (!pwd && extract.pwds[0]) pwd = (extract.pwds[0].match(/([A-Za-z0-9]{4})$/) || [])[1] || '';
  // input 值里可能直接是链接/提取码
  if (!shareUrl) shareUrl = extract.inputs.find((v) => /pan\.baidu\.com\/s\//.test(v)) || '';
  if (!pwd) pwd = extract.inputs.find((v) => /^[A-Za-z0-9]{4}$/.test(v)) || '';

  log(`解析出: url=${shareUrl || '(无)'} pwd=${pwd || '(无)'}`);

  log('--- 捕获的接口 ---');
  [...new Set(reqs)].slice(0, 15).forEach((r) => log('   ' + r));

  await ctx.close();

  if (!shareUrl) { log('!! 没拿到分享链接，无法验证'); process.exit(7); }

  // ---------------- 匿名访客验证 ----------------
  log('=== 匿名访客验证（全新上下文，无登录 cookie）===');
  const anon = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  const actx = await anon.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
  const ap = await actx.newPage();
  await ap.goto(shareUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await ap.waitForTimeout(6000);
  log('匿名访问 url = ' + ap.url());
  log('匿名访问 title = ' + await ap.title());
  log('匿名上下文 cookie 数 = ' + (await actx.cookies()).length + '（应为 0 或仅匿名 cookie）');

  // 若有提取码输入框则填入
  let filled = false;
  if (pwd) {
    for (const sel of ['input[placeholder*=提取码]', 'input[type=text]', 'input']) {
      const inp = ap.locator(sel).first();
      if (await inp.count()) {
        try { await inp.fill(pwd, { timeout: 5000 }); filled = true; log('已填入提取码到 ' + sel); break; } catch {}
      }
    }
    if (filled) {
      const go = ap.locator('button,a').filter({ hasText: /提取文件|提交|确定|提取/ }).first();
      if (await go.count()) { await go.click({ timeout: 8000 }).catch(() => {}); log('已点击提取'); }
      await ap.waitForTimeout(7000);
    }
  }

  const anonInfo = await ap.evaluate(() => ({ url: location.href, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 500) }));
  log('匿名最终 url = ' + anonInfo.url);
  log('匿名页面文本 = ' + anonInfo.text);

  const fname = decodeURIComponent(KW);
  const hit = anonInfo.text.includes('IP收敛') || anonInfo.text.includes('关于开展');
  log(`匿名单页是否出现文件名关键词 = ${hit}`);
  await ap.screenshot({ path: path.join(SHOTS, 'share-anon-verify.png'), timeout: 20000 }).catch(() => {});

  await anon.close();

  fs.writeFileSync(path.join(ROOT, 'share-result.json'), JSON.stringify({ url: shareUrl, pwd, days: DAYS, anonOk: hit, kw: KW }, null, 2), 'utf8');
  log('结果已写入 share-result.json');

  if (hit) { log(`✔✔ 分享已验证可用: ${shareUrl} 提取码 ${pwd}`); process.exit(0); }
  log('!! 匿名访问未看到文件名，分享可能未生效或需要登录'); process.exit(8);
})().catch((e) => { console.error('[sh] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
