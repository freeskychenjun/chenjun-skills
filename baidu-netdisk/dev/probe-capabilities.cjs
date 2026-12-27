// 只读探测：百度网盘还有哪些能力可直接用（不写任何东西）
const path = require('path');
const { chromium } = require('./lib/pw.cjs');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[pb] ' + m);
const PROFILE = 'C:/Users/Administrator/.dsh/baidu-pan/browser-profile';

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
    const out = { tok: !!tok, tests: {} };

    const tryGet = async (label, url) => {
      try {
        const res = await fetch(url, { credentials: 'include' });
        const t = await res.text();
        let j = null; try { j = JSON.parse(t); } catch {}
        out.tests[label] = j
          ? { status: res.status, errno: j.errno, count: (j.list || []).length,
              sample: (j.list || []).slice(0, 6).map((f) => f.server_filename || f.filename || f.path),
              extra: Object.keys(j).filter((k) => !['errno', 'list', 'request_id'].includes(k)).slice(0, 8) }
          : { status: res.status, ct: res.headers.get('content-type'), body: t.slice(0, 120) };
      } catch (e) { out.tests[label] = { error: e.message }; }
    };

    // 1) 子目录列举
    await tryGet('子目录 /4-工作', '/api/list?' + q({ ...base, dir: '/4-工作', order: 'name', desc: '0', showempty: '0', page: '1', num: '50', bdstoken: tok }));
    // 2) 关键词搜索
    await tryGet('搜索 key=报告', '/api/search?' + q({ ...base, key: '报告', dir: '/', recursion: '1', page: '1', num: '20', bdstoken: tok }));
    await tryGet('搜索 key=通知', '/api/search?' + q({ ...base, key: '通知', dir: '/', recursion: '1', page: '1', num: '20', bdstoken: tok }));
    // 3) 递归列目录
    await tryGet('递归列目录', '/api/listrecursion?' + q({ ...base, dir: '/', page: '1', num: '50', bdstoken: tok }));
    // 4) 分类列表（图片 category=3）
    await tryGet('分类 图片', '/api/categorylist?' + q({ ...base, category: '3', page: '1', num: '10', bdstoken: tok }));
    // 5) 容量
    await tryGet('容量', '/api/quota?' + q({ ...base, checkfree: '1', checkexpire: '1', bdstoken: tok }));
    // 6) 回收站
    await tryGet('回收站', '/api/recycle/list?' + q({ ...base, page: '1', num: '10', bdstoken: tok }));
    // 7) 分类列表（多试几个 category 值）
    for (const c of ['1', '2', '3', '4', '5']) {
      await tryGet('categorylist category=' + c, '/api/categorylist?' + q({ ...base, category: c, page: '1', num: '5', bdstoken: tok }));
    }
    // 8) 左侧分类导航的真实 href（决定 category 参数该写什么）
    out.navHrefs = [...document.querySelectorAll('a[class*=file-list-cate], a[href*="category"]')]
      .slice(0, 20)
      .map((a) => ({ txt: (a.innerText || '').trim().slice(0, 10), href: a.getAttribute('href') }));
    return out;
  });

  log('bdstoken = ' + r.tok);
  for (const [k, v] of Object.entries(r.tests)) log(`${k} → ${JSON.stringify(v)}`);
  log('--- 左侧分类导航 href ---');
  (r.navHrefs || []).forEach((h) => log('   ' + JSON.stringify(h)));

  await ctx.close();
})().catch((e) => { console.error('[pb] FAILED:', e && e.message); process.exit(1); });
