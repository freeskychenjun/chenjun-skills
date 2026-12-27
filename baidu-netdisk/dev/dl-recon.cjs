// 百度网盘 · 下载方案侦察（不做任何写操作/不下载，只探测）
const path = require('path');
const fs = require('fs');
const { chromium } = require('./lib/pw.cjs');

const ROOT = __dirname;
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
const TARGET = '晋城往事';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[dl] ' + m);

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (!(await ctx.cookies()).some((c) => c.name === 'BDUSS')) {
    log('!! 未登录'); await ctx.close(); process.exit(3);
  }

  await page.goto('https://pan.baidu.com/disk/main#/index?category=all', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(10000);
  log('页面 url = ' + page.url());

  // ---------- 路线一：内部 API ----------
  const api = await page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const out = { bdstoken: null, list: null, dl: null, errors: [] };

    try {
      const r = await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken', 'token', 'uk', 'isdocuser']) }), { credentials: 'include' });
      const j = await r.json();
      out.bdstoken = j && j.result ? j.result.bdstoken : null;
      out.uk = j && j.result ? j.result.uk : null;
      out.tv_raw = JSON.stringify(j).slice(0, 300);
    } catch (e) { out.errors.push('gettemplatevariable: ' + e.message); }

    try {
      const r = await fetch('/api/list?' + q({ ...base, dir: '/', order: 'name', desc: '0', showempty: '0', page: '1', num: '200', bdstoken: out.bdstoken || '' }), { credentials: 'include' });
      const j = await r.json();
      out.list_errno = j.errno;
      out.list_count = (j.list || []).length;
      const hit = (j.list || []).find((f) => (f.server_filename || '').includes('晋城往事'));
      out.hit = hit ? {
        fs_id: hit.fs_id, name: hit.server_filename, path: hit.path,
        size: hit.size, isdir: hit.isdir, md5: hit.md5, category: hit.category,
      } : null;
    } catch (e) { out.errors.push('list: ' + e.message); }

    // 试探下载直链接口（不带 sign，看它要什么）
    if (out.hit) {
      try {
        const r = await fetch('/api/download?' + q({
          ...base, fidlist: JSON.stringify([out.hit.fs_id]),
          type: 'dlink', vip: '2', bdstoken: out.bdstoken || '',
          sign: '', timestamp: '',
        }), { credentials: 'include' });
        const j = await r.json();
        out.dl_errno = j.errno;
        out.dl_raw = JSON.stringify(j).slice(0, 500);
      } catch (e) { out.errors.push('download: ' + e.message); }
    }
    return out;
  });

  log('--- 路线一：内部 API ---');
  log('bdstoken = ' + (api.bdstoken ? api.bdstoken.slice(0, 12) + '…' : '(未取到)'));
  log('uk = ' + api.uk);
  log('gettemplatevariable 原文 = ' + api.tv_raw);
  log('list errno = ' + api.list_errno + ' · 条目数 = ' + api.list_count);
  log('命中文件 = ' + JSON.stringify(api.hit));
  log('download 接口 errno = ' + api.dl_errno);
  log('download 原文 = ' + api.dl_raw);
  if (api.errors.length) log('错误: ' + api.errors.join(' | '));

  // ---------- 路线二：UI 结构侦察 ----------
  const ui = await page.evaluate((kw) => {
    const out = { row: null, candidates: [] };
    const nameEl = [...document.querySelectorAll('[class*=file-name],[class*=FileName],[class*=name-text]')]
      .find((e) => (e.innerText || '').includes(kw));
    if (nameEl) {
      // 向上找 4 层，记录每层的标签与类名
      const chain = [];
      let cur = nameEl;
      for (let i = 0; i < 5 && cur; i++) {
        chain.push({ tag: cur.tagName, cls: (cur.className || '').toString().slice(0, 90) });
        cur = cur.parentElement;
      }
      out.row = { text: (nameEl.innerText || '').split('\n')[0].slice(0, 40), chain };
    }
    document.querySelectorAll('[class*=download],[class*=Download],[title*=下载],[aria-label*=下载]').forEach((e) => {
      const t = (e.innerText || e.getAttribute('title') || e.getAttribute('aria-label') || '').trim().slice(0, 20);
      const r = e.getBoundingClientRect();
      out.candidates.push({ tag: e.tagName, cls: (e.className || '').toString().slice(0, 70), txt: t, w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out;
  }, TARGET);

  log('--- 路线二：UI 结构 ---');
  log('文件名元素祖先链 = ' + JSON.stringify(ui.row));
  log('含 download 特征的元素:');
  ui.candidates.slice(0, 20).forEach((c) => log('   ' + JSON.stringify(c)));

  await page.screenshot({ path: path.join(SHOTS, 'dl-recon.png'), timeout: 20000 }).catch(() => {});
  log('截图 -> shots/dl-recon.png');

  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('[dl] FAILED:', e && e.message); console.error(e && e.stack); process.exit(1); });
