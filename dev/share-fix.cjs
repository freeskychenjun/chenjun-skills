// 百度网盘 · 分享修复：改用无歧义提取码重建，并给验证器加反向对照；随后撤掉旧分享
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const KW = process.argv[2] || 'IP收敛';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[fx] ' + m);

// 无歧义字符集：剔除 i l o 0 1（视觉易混）
const SAFE = 'abcdefghjkmnpqrstuvwxyz23456789';
const safePwd = () => Array.from({ length: 4 }, () => SAFE[Math.floor(Math.random() * SAFE.length)]).join('');

const OLD = { shareId: 4673702756, shorturl: '130fdVp-i5ZNjVpdtzWitNQ' };

(async () => {
  const pwd = safePwd();
  log(`新的无歧义提取码 = ${pwd}  （字符集已剔除 i l o 0 1）`);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);

  const info = await page.evaluate(async (kw) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = (tv && tv.result && tv.result.bdstoken) || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    const hit = (j.list || []).find((f) => (f.server_filename || '').includes(kw));
    return { tok, fsid: hit ? hit.fs_id : null, name: hit ? hit.server_filename : null };
  }, KW);
  if (!info.fsid) { log('!! 未找到文件'); await ctx.close(); process.exit(4); }
  log(`目标: ${info.name} fs_id=${info.fsid}`);

  // ---- 新建分享 ----
  const res = await page.evaluate(async ({ fsid, period, pwd, tok }) => {
    const q = new URLSearchParams({ clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok }).toString();
    const body = new URLSearchParams({ fid_list: JSON.stringify([fsid]), period: String(period), pwd, channel: 'chunlei', schannel: '4' }).toString();
    const r = await fetch('/share/set?' + q, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return { status: r.status, raw: (await r.text()).slice(0, 900) };
  }, { fsid: info.fsid, period: '7', pwd, tok: info.tok });

  let j = null; try { j = JSON.parse(res.raw); } catch {}
  if (!j || j.errno !== 0) { log('!! 创建失败: ' + res.raw.slice(0, 300)); await ctx.close(); process.exit(5); }
  const link = j.link || ('https://pan.baidu.com/s/' + j.shorturl);
  const newShareId = j.shareid || ('shorturl:' + j.shorturl);
  log(`✔ 新分享已建: ${link} · 提取码 ${pwd} · shareid=${newShareId}`);

  // ---- 撤销旧分享（先探端点，零副作用）----
  log('--- 探测撤销端点（用不存在的 id，不产生副作用）---');
  const cancelProbe = await page.evaluate(async (tok) => {
    const base = { clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok };
    const out = [];
    for (const [ep, body] of [
      ['/share/cancel', 'shareid_list=[99999999999]'],
      ['/share/delete', 'shareid_list=[99999999999]'],
      ['/api/share/cancel', 'shareid_list=[99999999999]'],
    ]) {
      try {
        const r = await fetch(ep + '?' + new URLSearchParams(base).toString(), {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
        });
        const t = (await r.text()).slice(0, 200);
        out.push({ ep, status: r.status, ct: r.headers.get('content-type'), body: t });
      } catch (e) { out.push({ ep, error: e.message }); }
    }
    return out;
  }, info.tok);
  cancelProbe.forEach((p) => log('   ' + JSON.stringify(p)));

  const okEp = cancelProbe.find((p) => p.status === 200 && /errno/.test(p.body || ''));
  if (okEp) {
    log(`使用 ${okEp.ep} 撤销旧分享 shareid=${OLD.shareId} …`);
    const del = await page.evaluate(async ({ tok, ep, sid }) => {
      const base = { clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok };
      const r = await fetch(ep + '?' + new URLSearchParams(base).toString(), {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'shareid_list=[' + sid + ']',
      });
      return { status: r.status, body: (await r.text()).slice(0, 300) };
    }, { tok: info.tok, ep: okEp.ep, sid: OLD.shareId });
    log('撤销结果: ' + JSON.stringify(del));
  } else {
    log('!! 未探到可用的撤销端点，旧分享保留（将于 2026-10-06 自动过期）');
  }

  await ctx.close();

  // ---- 验证（含反向对照）----
  log('===== 验证新分享（含反向对照）=====');
  const test = async (code, label) => {
    const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
    try {
      const c = await b.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
      const p = await c.newPage();
      let verifyErrno = null, listOk = false, listTitle = '';
      p.on('response', async (resp) => {
        const u = resp.url();
        try {
          if (/\/share\/verify/.test(u)) { const t = await resp.text(); verifyErrno = JSON.parse(t).errno; }
          if (/\/share\/list/.test(u)) { const t = await resp.text(); const jj = JSON.parse(t); listOk = jj.errno === 0; listTitle = jj.title || ''; }
        } catch {}
      });
      await p.goto(link, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await p.waitForTimeout(6000);
      const inp = p.locator('input[placeholder*=提取码], input[type=text]').first();
      if (await inp.count()) {
        await inp.click({ timeout: 8000 });
        await p.keyboard.type(code, { delay: 130 });
        await p.waitForTimeout(600);
        await p.keyboard.press('Enter');
      }
      await p.waitForTimeout(10000);
      const advanced = !/\/share\/init/.test(p.url());
      const title = await p.title();
      await p.screenshot({ path: path.join(SHOTS, `fx-${label}.png`), timeout: 20000 }).catch(() => {});
      log(`[${label}] code=${code} verify_errno=${verifyErrno} listOk=${listOk} 前进=${advanced}`);
      log(`[${label}] title=${title}  接口title=${listTitle}`);
      return { advanced, listOk, verifyErrno, title, listTitle };
    } finally { await b.close(); }
  };

  const neg = await test('zzzz', 'negative');
  const pos = await test(pwd, 'positive');

  const negOk = !neg.advanced;                                    // 错码必须被拒
  const posOk = pos.advanced && pos.listOk;                        // 对码必须通过
  log('--- 判定 ---');
  log(`反向对照（错码被拒）= ${negOk}   正向（对码通过）= ${posOk}`);

  const out = {
    name: info.name, url: link, pwd, period: '7',
    shareid: newShareId,
    anonVerified: posOk, negativeControlPassed: negOk,
    oldShare: { ...OLD, note: '提取码含数字1易与小写l混淆，已弃用' },
    verifiedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(ROOT, 'share-result.json'), JSON.stringify(out, null, 2), 'utf8');
  log('结果 -> share-result.json');

  if (posOk && negOk) { log(`✔✔ 新分享通过（含反向对照）: ${link} 提取码 ${pwd}`); process.exit(0); }
  log('!! 验证未通过'); process.exit(8);
})().catch((e) => { console.error('[fx] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
