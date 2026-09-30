// 百度网盘 · 分享故障诊断
// Part 1（登录态）：打开「我的分享」，抓权威分享记录（真实提取码/状态/有效期）
// Part 2（匿名）：错码 vs 对码 —— 检验我的验证器是否存在假阳性
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[dg] ' + m);

const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'share-result.json'), 'utf8'));
log(`记录中的分享: ${r.url} 提取码=${r.pwd}`);

// ---------------- Part 1：我的分享 ----------------
const part1 = async () => {
  log('===== Part 1：登录态下查「我的分享」权威记录 =====');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  const hits = [];
  page.on('response', async (resp) => {
    const u = resp.url();
    if (/share/i.test(u) && !/\.(js|css|png|jpg|gif|svg|woff)/i.test(u)) {
      let body = '';
      try { body = (await resp.text()).slice(0, 1200); } catch {}
      if (/"pwd"|shorturl|shareid/.test(body)) hits.push({ u: u.slice(0, 160), body });
    }
  });

  await page.goto('https://pan.baidu.com/disk/main#/share', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(14000);
  log('页面 url = ' + page.url());
  const txt = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 900));
  log('页面文本 = ' + txt);
  await page.screenshot({ path: path.join(SHOTS, 'diag-myshares.png'), timeout: 20000 }).catch(() => {});

  log(`--- 含分享记录的响应 (${hits.length}) ---`);
  hits.slice(0, 6).forEach((h) => { log('  ' + h.u); log('    ' + h.body.replace(/\s+/g, ' ').slice(0, 700)); });
  if (!hits.length) log('  (未捕获到含 pwd/shorturl 的响应)');

  await ctx.close();
};

// ---------------- Part 2：错码 vs 对码 ----------------
const tryCode = async (code, label) => {
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try {
    const c = await b.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
    const p = await c.newPage();
    const seen = [];
    p.on('response', async (resp) => {
      const u = resp.url();
      if (/\/share\/(verify|list)/.test(u)) {
        let body = '';
        try { body = (await resp.text()).slice(0, 400); } catch (e) { body = '(读取失败 ' + e.message + ')'; }
        seen.push({ u: u.slice(0, 110), status: resp.status(), body });
      }
    });
    await p.goto(r.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForTimeout(6000);
    const inp = p.locator('input[placeholder*=提取码], input[type=text]').first();
    if (!(await inp.count())) { log(`[${label}] 无提取码输入框`); return { advanced: false }; }
    await inp.click({ timeout: 8000 });
    await p.keyboard.type(code, { delay: 120 });
    await p.waitForTimeout(600);
    await p.keyboard.press('Enter');
    await p.waitForTimeout(10000);

    const finalUrl = p.url();
    const title = await p.title();
    const text = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 200));
    const advanced = !/\/share\/init/.test(finalUrl);
    log(`[${label}] code=${code} 前进=${advanced}`);
    log(`[${label}] 最终 url = ${finalUrl}`);
    log(`[${label}] title = ${title}`);
    log(`[${label}] 文本 = ${text}`);
    seen.forEach((s) => log(`[${label}]   ${s.status} ${s.u}\n         ${s.body.replace(/\s+/g, ' ')}`));
    await p.screenshot({ path: path.join(SHOTS, `diag-code-${label}.png`), timeout: 20000 }).catch(() => {});
    return { advanced, finalUrl, title, text };
  } finally { await b.close(); }
};

(async () => {
  await part1();

  log('===== Part 2：验证器假阳性自检 =====');
  log('--- 2a. 故意用错误提取码（zzzz）---');
  const wrong = await tryCode('zzzz', 'wrong');

  log('--- 2b. 用记录中的提取码 ---');
  const right = await tryCode(r.pwd, 'right');

  log('===== 结论 =====');
  log(`错码是否也能"前进": ${wrong.advanced}   ← 若为 true，则我的验证器有假阳性，之前"验证通过"不成立`);
  log(`对码是否前进:      ${right.advanced}`);
})().catch((e) => { console.error('[dg] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
