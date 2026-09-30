// 百度网盘 · 下载：驱动 UI 触发下载 + 抓取真实下载请求（学习 sign 参数）
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const TARGET = '晋城往事';
const DEST_DIR = path.join(os.homedir(), 'Desktop');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[dl] ' + m);

const captured = { reqs: [], dlink: null, download: null };

(async () => {
  if (!fs.existsSync(DEST_DIR)) { log('!! 桌面目录不存在: ' + DEST_DIR); process.exit(5); }
  log('目标桌面目录 = ' + DEST_DIR);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  // 抓所有可能是下载的请求
  ctx.on('request', (r) => {
    const u = r.url();
    if (/\/api\/download|d\.pcs\.baidu\.com|rest\/2\.0\/pcs|dlink/i.test(u)) {
      captured.reqs.push(r.method() + ' ' + u);
      log('  [请求] ' + r.method() + ' ' + u.slice(0, 300));
    }
  });

  let resolveDl;
  const dlPromise = new Promise((res) => { resolveDl = res; });
  ctx.on('page', (p) => log('  [事件] 新页面: ' + p.url()));
  page.on('download', (d) => { log('  [事件] page download: ' + d.suggestedFilename()); resolveDl(d); });
  ctx.on('download', (d) => { log('  [事件] ctx  download: ' + d.suggestedFilename()); resolveDl(d); });

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(10000);
  log('已加载，开始定位文件');

  const nameLoc = page.locator('[class*=file-name]', { hasText: TARGET }).first();
  if (!(await nameLoc.count())) { log('!! 未找到文件行'); await ctx.close(); process.exit(4); }
  const box = await nameLoc.boundingBox();
  log('文件行位置 = ' + JSON.stringify(box));
  const row = page.locator('tr.wp-s-pan-table__body-row', { hasText: TARGET }).first();
  log('行元素数 = ' + await row.count());

  const dumpVisible = async (tag) => {
    const v = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('button,li,a,span,div').forEach((e) => {
        const t = (e.innerText || '').trim();
        if (!t || t.length > 8) return;
        if (!/下载/.test(t)) return;
        const r = e.getBoundingClientRect();
        if (r.width < 10 || r.height < 8) return;
        out.push({ tag: e.tagName, cls: (e.className || '').toString().slice(0, 60), txt: t, x: Math.round(r.x), y: Math.round(r.y) });
      });
      return out;
    });
    log(`--- ${tag}: 可见且含「下载」的元素 (${v.length}) ---`);
    v.slice(0, 15).forEach((e) => log('    ' + JSON.stringify(e)));
    return v;
  };

  // 等到下载事件或超时
  const waitDl = async (ms, tag) => {
    log(`等待下载事件（${tag}）…`);
    const got = await Promise.race([
      dlPromise,
      new Promise((r) => setTimeout(() => r(null), ms)),
    ]);
    if (got) { captured.download = got; log(`✔ 收到下载事件: ${got.suggestedFilename()}`); return got; }
    log(`✘ ${tag} 未触发下载`);
    return null;
  };

  // ---- 策略 1：右键菜单 ----
  log('=== 策略1：右键点击文件名 ===');
  await nameLoc.click({ button: 'right', timeout: 10000 }).catch((e) => log('右键失败: ' + e.message.split('\n')[0]));
  await page.waitForTimeout(2500);
  await dumpVisible('右键后');
  let dl = null;
  const menuDl = page.locator('li,div,span').filter({ hasText: /^下载$/ }).first();
  if (await menuDl.count()) {
    log('找到右键菜单「下载」项，点击');
    await menuDl.click({ timeout: 8000 }).catch((e) => log('点击菜单失败: ' + e.message.split('\n')[0]));
    dl = await waitDl(20000, '右键菜单');
  } else {
    log('右键菜单里没找到「下载」');
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(1000);
  }

  // ---- 策略 2：hover 行露出操作图标 ----
  if (!dl) {
    log('=== 策略2：hover 行 ===');
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(2500);
    const v = await dumpVisible('hover 后');
    const cand = page.locator('button,a,i,span').filter({ hasText: /^下载$/ }).first();
    if (v.length && (await cand.count())) {
      log('点击 hover 露出的「下载」');
      await cand.click({ timeout: 8000 }).catch((e) => log('点击失败: ' + e.message.split('\n')[0]));
      dl = await waitDl(20000, 'hover 图标');
    } else {
      log('hover 后仍无可见「下载」');
    }
  }

  // ---- 策略 3：勾选行 -> 工具栏下载 ----
  if (!dl) {
    log('=== 策略3：勾选行后用工具栏 ===');
    const cb = row.locator('input[type=checkbox], .u-checkbox, [class*=checkbox]').first();
    if (await cb.count()) {
      await cb.click({ timeout: 8000 }).catch((e) => log('勾选失败: ' + e.message.split('\n')[0]));
      await page.waitForTimeout(2500);
      await dumpVisible('勾选后');
      const bar = page.locator('button,a,span,div').filter({ hasText: /^下载$/ }).first();
      if (await bar.count()) {
        log('点击工具栏「下载」');
        await bar.click({ timeout: 8000 }).catch((e) => log('点击失败: ' + e.message.split('\n')[0]));
        dl = await waitDl(25000, '工具栏');
      } else { log('工具栏无「下载」'); }
    } else { log('未找到行内复选框'); }
  }

  await page.screenshot({ path: path.join(SHOTS, 'dl-after.png'), timeout: 20000 }).catch(() => {});

  // ---- 保存 ----
  if (dl) {
    const dest = path.join(DEST_DIR, '晋城往事简谱.jpg');
    await dl.saveAs(dest);
    const st = fs.statSync(dest);
    log(`✔✔ 已保存: ${dest}  (${st.size} 字节, 期望 157661)`);
    log('内容一致 = ' + (st.size === 157661));
  } else {
    log('!! 三种策略都未触发下载');
  }

  log('--- 捕获到的下载相关请求 ---');
  if (captured.reqs.length) captured.reqs.forEach((r) => log('  ' + r));
  else log('  (无)');

  await ctx.close();
  process.exit(dl ? 0 : 6);
})().catch((e) => { console.error('[dl] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
