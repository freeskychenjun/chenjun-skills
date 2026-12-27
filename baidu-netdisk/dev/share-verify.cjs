// 百度网盘 · 分享链接匿名可用性验证（判据已修正）
// 教训：分享页的标题与 PDF 正文在 iframe/非 body 文本中，document.body.innerText 抓不到文件名，
//       用"body 文本含文件名"当判据会假阴性。正确判据：
//         ① URL 从 /share/init 前进到 /s/<shorturl>（说明提取码被接受）
//         ② /share/list 响应 errno=0 且 title 含目标文件名（权威）
//         ③ 页面出现「过期时间」/「保存到网盘」等分享页特征
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const SHOTS = path.join(ROOT, 'shots');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[vf] ' + m);

const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'share-result.json'), 'utf8'));
const wantName = r.name || '';
log(`待验证: ${r.url}  提取码 ${r.pwd}  期望文件 ${wantName}`);

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  const ctx = await browser.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();

  let listBody = '';
  page.on('response', async (resp) => {
    const u = resp.url();
    if (/\/share\/list|share\/verify/i.test(u)) {
      try { const t = await resp.text(); if (/\/share\/list/.test(u)) listBody = t; } catch {}
    }
  });

  await page.goto(r.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  const landingUrl = page.url();
  log('落地 url = ' + landingUrl);

  const inp = page.locator('input[placeholder*=提取码], input[type=text]').first();
  if (await inp.count()) {
    await inp.click({ timeout: 8000 });
    await page.keyboard.type(r.pwd, { delay: 120 });
    log('已键盘输入提取码 = ' + JSON.stringify(await inp.inputValue().catch(() => '')));
    await page.waitForTimeout(700);
    await page.keyboard.press('Enter');
    log('已回车提交');
  } else { log('（无提取码输入框，可能是无码分享）'); }

  await page.waitForTimeout(11000);

  const finalUrl = page.url();
  const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  // 顺带把 iframe 里的文本也读出来
  const frameTexts = [];
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    try { frameTexts.push((await f.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 200)); } catch {}
  }
  const title = await page.title();

  log('最终 url = ' + finalUrl);
  log('页面 title = ' + title);
  log('主框架文本 = ' + text.slice(0, 260));
  frameTexts.forEach((t, i) => log(`iframe[${i}] 文本 = ` + t));

  // ---- 判据 ----
  const c1 = !/\/share\/init/.test(finalUrl) && /\/s\//.test(finalUrl);
  let c2 = false, listTitle = '';
  try { const j = JSON.parse(listBody); listTitle = j.title || ''; c2 = j.errno === 0 && listTitle.includes(wantName.replace(/\.pdf$/i, '')); } catch {}
  const c3 = /过期时间|保存到网盘|保存到：|提取文件/.test(text) || /过期时间/.test(title);

  log('--- 判据 ---');
  log(`① URL 已从 /share/init 前进: ${c1}  (${finalUrl})`);
  log(`② /share/list errno=0 且 title 命中: ${c2}  (title="${listTitle}")`);
  log(`③ 页面含分享页特征: ${c3}`);

  const ok = c1 && (c2 || c3);
  await page.screenshot({ path: path.join(SHOTS, 'share-verify-final.png'), timeout: 20000 }).catch(() => {});
  await browser.close();

  if (ok) { log('✔✔ 匿名访客可正常提取，分享有效'); process.exit(0); }
  log('!! 验证未通过'); process.exit(8);
})().catch((e) => { console.error('[vf] FAILED:', e && e.message); process.exit(1); });
