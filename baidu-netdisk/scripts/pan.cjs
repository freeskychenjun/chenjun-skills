// 百度网盘 · 统一入口
//   node pan.cjs verify                             # 验证登录态是否还在（不扫码）+ 抓接口
//   node pan.cjs list [分类]                         # 列文件；分类 all(默认)/video/audio/doc/other/bt（图片不支持，见下）
//   node pan.cjs search <关键词...> [--ext=pdf] [--path] # 全盘搜索（多关键字空格/逗号分隔，AND；递归子目录，写 search-result.json）
//   node pan.cjs search-dir <网盘目录> <关键词...> [--ext] [--path]  # 权威遍历（/api/list 递归，无 500 召回上限，撞上限时用它核对）
//   node pan.cjs resolve <名称关键词>            # 只解析目标文件（打印路径/fs_id，不做任何改动）
//   node pan.cjs download <名称关键词> [目标目录]       # 下载（含大小与文件头校验）
//   node pan.cjs download-dir <网盘目录> [本地目录] [--recursive] [--skip-existing]
//   node pan.cjs upload <本地文件> [网盘目录] [--force] # 上传（默认拒绝同名覆盖，上传后独立验证）
//   node pan.cjs upload-dir <本地目录> [网盘目标目录] [--force]  # 批量上传并保持相对结构（逐个校验文件名未被改名）
//   node pan.cjs share <名称关键词> [有效期] [提取码]    # 分享（创建后自动做匿名访客验证，含反向对照）
//   node pan.cjs share-dir <网盘目录> [--period=7] [--recursive] [--yes]  # 批量分享（无 --yes 只打印计划）
//   node pan.cjs shares [--expiring=N] [--invalid] [--limit=N]   # 我的分享管理（列表/筛选，只读）
//   node pan.cjs share-cancel <shareId...> [--yes]               # 撤销分享（执行后独立验证链接确已失效）
// 关键词查找一律走 /api/search（全盘递归）：根目录列表点不到子目录里的文件，而网盘文件几乎都在子目录。
// /api/search 是分词模糊匹配（"四方井" 会召回 "四方村"/"走四方"），结果必须本地按文件名再收窄。
// 搜索无副作用（只读）；但走的是百度搜索索引，可能漏掉未索引文件。
//   node pan.cjs login                              # 提示重新登录（见 pan-login-headed.cjs）
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('./lib/pw.cjs');

// 数据目录（登录态 profile、截图、下载、分享结果）与技能代码目录分离：
// 技能目录可能被版本管理或只读，且 profile 内含登录凭据，不适合塞在技能里。
// 可用环境变量 BAIDU_PAN_HOME 覆盖。
const DATA_HOME = process.env.BAIDU_PAN_HOME || path.join(os.homedir(), '.dsh', 'baidu-pan');
const ROOT = DATA_HOME;                 // 沿用旧变量名，所有产物都落在数据目录
const PROFILE = path.join(ROOT, 'browser-profile');
const SHOTS = path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const log = (m) => console.log('[pan] ' + m);

// 分类 → 页面 hash。**实测值**（2026-09-30 逐个点击左侧分类导航、读 location.hash 取得）：
//   视频=1  音频=2  文档=4  其它=6  种子=7
//   图片不是 category 索引，而是独立的 #/timeline 视图 —— list 不支持，不要假装支持。
const CATEGORY = { all: 'all', video: '1', audio: '2', doc: '4', other: '6', bt: '7' };

const launch = (headless = true) =>
  chromium.launchPersistentContext(PROFILE, {
    headless, userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });

const isLoggedIn = async (ctx) => (await ctx.cookies()).some((c) => c.name === 'BDUSS');

const readListing = async (page) =>
  page.evaluate(() => {
    const seen = new Set(), out = [];
    document.querySelectorAll('[class*=file-name],[class*=FileName],[class*=file_name],[class*=item-name],[class*=name-text]').forEach((e) => {
      const t = (e.innerText || '').trim().split('\n')[0].trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    });
    return out;
  });

// /api/list 权威元数据（不需 sign，只要 bdstoken）；dir 默认根目录。
// bdstoken 进程内缓存：walkRemote 遍历数千目录时，每次都重取一次 token 会白白翻倍请求
// （实测 863 目录 251s，缓存后明显下降）。
let _BDSTOKEN = '';
const apiList = async (page, dir = '/') => {
  const r = await page.evaluate(async ({ dir, tok }) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    if (!tok) {
      const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include', signal: AbortSignal.timeout(30000) })).json();
      tok = (tv && tv.result && tv.result.bdstoken) || '';
    }
    // fetch 必须带超时：实测大目录树长时间并发列举会被服务端拖慢，一条悬挂连接就能把 worker 永远卡住。
    // ⚠️ 注意链式顺序：.then(r=>r.json()) 在前、.catch 在后（catch 兜住超时/网络错，返回 errno:-1 的占位）。
    //    这个函数我连破两次：一次把 .catch 挂到 Response 上（TypeError），一次丢了 .json()（errno:undefined、恒 0 条）。
    //    两次都是 search-dir 回归当场抓出来的——改这里必须跑 search-dir，别用 list（它走 DOM 不走 apiList）。
    const j = await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include', signal: AbortSignal.timeout(30000) })
      .then((r) => r.json())
      .catch(() => ({ errno: -1, _timeout: true }));
    return { tok, errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, size: f.size, fs_id: f.fs_id, isdir: !!f.isdir, path: f.path })) };
  }, { dir, tok: _BDSTOKEN });
  if (r.tok) _BDSTOKEN = r.tok;
  delete r.tok;
  return r;
};

// /api/search 全盘搜索（只要 bdstoken，无需 sign；recursion=1 递归到所有子目录）
// ⚠️ 三条实测教训（都踩过）：
//   1) page/num 被服务端忽略：num=100 也一次返回全部命中（实测 474 条），page=2..20 把同一批原样再给一遍；
//      曾按「本页条数 < num 就停」写循环，结果放大 20 倍（474 → 9480）⇒ 必须按 path 去重 + 看 has_more。
//   2) 命中是**分词模糊**的，不是「路径/文件名含完整关键词」：关键词「四方井」的 444 个文件里，8 个只是
//      「四方村 / 走四方 / 四方坪」这类分词命中（路径与文件名都不含「四方井」）⇒ 调用方必须自己再收窄（见 findTargets）。
//   3) 走的是百度搜索索引，可能不含未索引文件 ⇒「搜到 0 条」不等于「网盘里没有」。
//   4) **每词召回上限 500 条**（2026-09-30 实测：洪水/廖坊都恰好返回 500，四方井 474 未撞）。
//      撞上限时结果被**静默截断**，AND 过滤会漏文件（实测漏了 1/4 个 .doc）。
//      ⇒ capped=true 时调用方必须警告用户；要完备结果改用 search-dir 走 /api/list 权威遍历。
const apiSearch = async (page, kw, dir = '/') =>
  page.evaluate(async ({ kw, dir }) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1, channel: 'chunlei' };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const seen = new Set(), out = [];
    let pages = 0;
    for (let p = 1; p <= 20; p++) {
      const j = await (await fetch('/api/search?' + q({ ...base, bdstoken: tok, key: kw, dir, recursion: 1, page: p, num: 100, order: 'time', desc: 1 }), { credentials: 'include' })).json();
      if (j.errno !== 0) return { errno: j.errno, msg: j.show_msg || '', list: out, pages };
      pages++;
      const batch = j.list || [];
      let fresh = 0;
      batch.forEach((f) => { if (!seen.has(f.path)) { seen.add(f.path); out.push({ name: f.server_filename, path: f.path, size: f.size, fs_id: f.fs_id, isdir: !!f.isdir, server_mtime: f.server_mtime }); fresh++; } });
      if (!j.has_more || !batch.length || fresh === 0) break;
    }
    return { errno: 0, list: out, pages, capped: out.length >= 500 };
  }, { kw, dir });

// 多关键字：按空白/中英文逗号切分（search 命令与 findTargets 共用）
const parseKws = (s) => String(s).split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean);

// 多关键字召回：**逐词**调用 /api/search，按 path 去重取并集。
// 为什么不拿整串去搜：接口是分词模糊的，整串「四方井 报告」的召回并不等于
// 「同时含两词」的文件（实测会漏）；逐词召回 + 本地 AND 过滤才完备。
// 代价：N 个关键字 = N 倍召回请求（正确优先，慢可接受）。
const apiSearchMulti = async (page, kws, dir = '/') => {
  const seen = new Set(), out = [];
  let pages = 0, recalledRaw = 0, capped = false;
  for (const kw of kws) {
    const r = await apiSearch(page, kw, dir);
    if (r.errno !== 0) return r;
    pages += r.pages;
    recalledRaw += r.list.length;
    if (r.capped) capped = true;
    r.list.forEach((f) => { if (!seen.has(f.path)) { seen.add(f.path); out.push(f); } });
  }
  return { errno: 0, list: out, pages, recalledRaw, kwCount: kws.length, capped };
};

// 由关键词解析目标文件：/api/search 全盘召回 → 本地按文件名收窄（download / share 共用这一套解析）
// kw 支持多关键字（空格/逗号分隔，AND 语义）：`download "四方井 报告"` 会匹配名字同时含两词的文件
const findTargets = async (page, kw, opts = {}) => {
  const kws = parseKws(kw);
  const single = kws.length === 1;
  const s = single ? await apiSearch(page, kws[0], '/') : await apiSearchMulti(page, kws, '/');   // ⚠️ dir 只有 '/' 有效：给子目录会静默返回 0 条（见 references/pitfalls.md 4.7）
  if (s.errno !== 0) throw new Error('/api/search errno=' + s.errno + ' ' + (s.msg || ''));
  if (s.capped) log('  !! 召回撞 500 上限——目标解析可能漏文件；要完备清单先用 search-dir 权威遍历核对');
  const files = s.list.filter((f) => !f.isdir);
  const hit = opts.pathMatch ? (f) => kws.every((k) => f.path.includes(k)) : (f) => kws.every((k) => f.name.includes(k));
  // 「完全同名」只在单关键字时有意义；多关键字时 exact 恒空，走 matched 的唯一性判定
  return { recalled: s.list.length, matched: files.filter(hit), exact: single ? files.filter((f) => f.name === kws[0]) : [] };
};

// 从候选中选唯一目标；有歧义只报告不猜（下载/分享点错文件，比报错更糟）
const pickTarget = (r, kw) => {
  if (r.exact.length) return { ok: true, meta: r.exact[0] };
  if (r.matched.length === 1) return { ok: true, meta: r.matched[0] };
  if (!r.matched.length) {
    log(`!! 没有文件名含「${kw}」的文件（接口召回 ${r.recalled} 条，均为分词模糊命中）`);
    return { ok: false, reason: 'not-found' };
  }
  log(`!! 文件名含「${kw}」的有 ${r.matched.length} 个，关键词不够精确，请给更完整的文件名（不要用目录收窄，--dir 不可用）：`);
  r.matched.slice(0, 15).forEach((f) => log(`   - ${f.name}  (${(f.size / 1048576).toFixed(2)}MB)  ${f.path}`));
  return { ok: false, reason: 'ambiguous', candidates: r.matched };
};

const MAGIC = (head) => {
  const h = [...head].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;
  // OLE2 复合文档（D0 CF 11 E0 A1 B1 1A E1）：老版 .doc/.xls/.ppt/.msi 的标准签名。
  // 实测教训：下载 .doc 时大小完全一致，却因白名单缺 OLE2 被误判「校验未通过」（退出码 6）。
  const isOle2 = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
  const ok = isJpeg || isPng || isZip || isPdf || isOle2;
  return { h, ok, isJpeg, isPng, isZip, isPdf, isOle2 };
};

// ---------------- 下载 ----------------
const downloadFile = async (ctx, page, kw, destDir, opts = {}) => {
  fs.mkdirSync(destDir, { recursive: true });
  log(`下载 · 关键词=${kw} · 目标目录=${destDir}`);

  const picked = pickTarget(await findTargets(page, kw, { dir: opts.dir }), kw);
  if (!picked.ok) return null;
  const meta = picked.meta;
  log(`网盘元数据: ${meta.name} · ${meta.size} 字节 · ${meta.path}`);

  // 命中可能在任意子目录，而根目录列表里点不到子目录里的行 —— 先把页面导航到它所在目录
  // （根目录命中时 dirPath='/'，跳过导航，与原行为一致）
  const dirPath = meta.path.slice(0, meta.path.lastIndexOf('/')) || '/';
  if (dirPath !== '/') {
    log(`导航到目录: ${dirPath}`);
    await page.goto('https://pan.baidu.com/disk/main#/index?category=all&path=' + encodeURIComponent(dirPath), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(9000);
  }

  const nameLoc = page.locator('[class*=file-name]', { hasText: meta.name }).first();
  if (!(await nameLoc.count())) { log('!! 页面未定位到该文件行'); return null; }

  let resolveDl;
  const dlP = new Promise((r) => { resolveDl = r; });
  const onDl = (d) => { log('  收到下载事件: ' + d.suggestedFilename()); resolveDl(d); };
  page.on('download', onDl); ctx.on('download', onDl);

  log('右键文件行 …');
  await nameLoc.click({ button: 'right', timeout: 15000 });
  await page.waitForTimeout(2500);
  const menu = page.locator('.wp-s-ctx-menu__item-text, .wp-s-ctx-menu__item').filter({ hasText: /^下载$/ }).first();
  if (!(await menu.count())) { log('!! 右键菜单无「下载」'); await page.keyboard.press('Escape').catch(() => {}); return null; }
  await menu.click({ timeout: 10000 });

  const dl = await Promise.race([dlP, new Promise((r) => setTimeout(() => r(null), 60000))]);
  if (!dl) { log('!! 60 秒内未收到下载事件'); return null; }

  const dest = path.join(destDir, meta.name);
  await dl.saveAs(dest);
  const st = fs.statSync(dest);
  const m = MAGIC(fs.readFileSync(dest).subarray(0, 4));
  log(`已保存: ${dest}`);
  log(`  大小 ${st.size} / 期望 ${meta.size} → 一致=${st.size === meta.size}`);
  log(`  魔数 ${m.h} → JPEG=${m.isJpeg} PNG=${m.isPng} ZIP=${m.isZip} PDF=${m.isPdf} OLE2=${m.isOle2}`);
  if (st.size !== meta.size || !m.ok) { log('!! 校验未通过（可能下到错误页或文件被截断）'); return { dest, ok: false }; }
  log('✔ 校验通过');
  return { dest, ok: true, size: st.size };
};

// ---------------- 批量：公共 ----------------

// 递归列远端目录（靠 /api/list?dir= 逐层走；不用 /api/listrecursion，实测它不是真递归）。
// 并发 8：大目录树有数千个子目录（实测廖坊相关 4350 个），串行要十几分钟，8 并发约 2-3 分钟；
// /api/list 是只读列表接口，这个量级实测无压力。
const walkRemote = async (page, dir, recursive) => {
  const files = [], dirs = [], errors = [], seen = new Set();
  const queue = [dir];
  const CONC = 8;
  const worker = async () => {
    while (queue.length) {
      const d = queue.shift();
      if (seen.has(d)) continue;
      seen.add(d);
      const r = await apiList(page, d);
      if (r.errno !== 0) { errors.push({ dir: d, errno: r.errno }); continue; }
      for (const f of r.list) {
        if (f.isdir) { dirs.push(f.path); if (recursive) queue.push(f.path); }
        else files.push(f);
      }
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  return { files, dirs, errors };
};

// 本地目录树（返回相对路径，用于保持结构）
const walkLocal = (dir) => {
  const out = [];
  const rec = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const a = path.join(abs, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) rec(a, r);
      else if (e.isFile()) out.push({ abs: a, rel: r, size: fs.statSync(a).size });
    }
  };
  rec(dir, '');
  return out;
};

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 按「文件名完全相等」定位列表行。
// ⚠️ 不能直接用 Playwright 的 hasText 正则做精确匹配：百度文件名元素的 innerText 是
//    "名字\n 名字" 这种重复两行结构（早期 readListing 里就踩过），^\s*name\s*$ 永远匹配不上。
//    所以在页内取「第一个非空行」比对，命中后打标记再用 locator 操作。
const rowByName = async (page, name) => {
  for (let i = 0; i < 6; i++) {
    const hit = await page.evaluate((nm) => {
      document.querySelectorAll('[data-dsh-target]').forEach((e) => e.removeAttribute('data-dsh-target'));
      const el = [...document.querySelectorAll('[class*=file-name]')].find((e) => {
        const first = (e.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
        return first === nm;
      });
      if (!el) return false;
      el.setAttribute('data-dsh-target', '1');
      return true;
    }, name);
    if (hit) {
      const loc = page.locator('[data-dsh-target]').first();
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(300);
      return loc;
    }
    await page.mouse.wheel(0, 1200);      // 行可能在折叠区外
    await page.waitForTimeout(900);
  }
  return null;
};

// 导航到远端目录（并确认页面真的进去了）
const gotoRemoteDir = async (page, dir) => {
  await page.goto('https://pan.baidu.com/disk/main#/index?category=all&path=' + encodeURIComponent(dir), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(7000);
  const info = await page.evaluate(() => ({ hash: location.hash, rows: document.querySelectorAll('[class*=file-name]').length }));
  return info;
};

// 下载单个已知文件到指定本地路径，并校验大小
const downloadRow = async (ctx, page, meta, dest) => {
  const loc = await rowByName(page, meta.name);
  if (!loc) return { ok: false, reason: 'row-not-found' };
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  let resolveDl;
  const p = new Promise((r) => { resolveDl = r; });
  const onDl = (d) => resolveDl(d);
  page.on('download', onDl); ctx.on('download', onDl);
  try {
    await loc.click({ button: 'right', timeout: 15000 });
    await page.waitForTimeout(1800);
    const menu = page.locator('.wp-s-ctx-menu__item-text, .wp-s-ctx-menu__item').filter({ hasText: /^下载$/ }).first();
    if (!(await menu.count())) { await page.keyboard.press('Escape').catch(() => {}); return { ok: false, reason: 'no-menu' }; }
    await menu.click({ timeout: 10000 });
    const dl = await Promise.race([p, new Promise((r) => setTimeout(() => r(null), 90000))]);
    if (!dl) return { ok: false, reason: 'timeout' };
    await dl.saveAs(dest);
    const st = fs.statSync(dest);
    if (st.size !== meta.size) return { ok: false, reason: 'size-mismatch', got: st.size, want: meta.size };
    return { ok: true, size: st.size };
  } finally {
    page.off('download', onDl); ctx.off('download', onDl);
  }
};

// 批量下载某远端目录（保持子目录结构）
const downloadDir = async (ctx, page, remoteDir, destDir, opts = {}) => {
  fs.mkdirSync(destDir, { recursive: true });
  log(`批量下载 · 远端=${remoteDir} · 本地=${destDir}${opts.recursive ? ' · 递归' : ''}${opts.skipExisting ? ' · 跳过已存在' : ''}`);
  const { files, dirs, errors } = await walkRemote(page, remoteDir, !!opts.recursive);
  log(`  远端扫描: 文件 ${files.length} · 子目录 ${dirs.length}${opts.recursive ? '' : '（未递归，只含本级）'}`);
  if (errors.length) log(`  !! 有 ${errors.length} 个目录列举失败: ` + JSON.stringify(errors.slice(0, 3)));
  if (!files.length) return { ok: true, total: 0, done: 0, skipped: 0, failed: 0 };

  // 按父目录分组：每组只导航一次，避免"一个文件一次导航"
  const byDir = new Map();
  const base = remoteDir.replace(/\/+$/, '');
  for (const f of files) {
    const parent = f.path.slice(0, f.path.lastIndexOf('/')) || '/';
    if (!byDir.has(parent)) byDir.set(parent, []);
    byDir.get(parent).push(f);
  }
  log(`  按 ${byDir.size} 个目录分组，逐目录导航`);

  let done = 0, skipped = 0, failed = 0, bytes = 0;
  const fails = [];
  let cur = '/';                       // run() 已把页面导航到根目录
  for (const [dir, list] of byDir) {
    if (dir !== cur) {
      const info = await gotoRemoteDir(page, dir);
      cur = dir;
      log(`  进入 ${dir} · hash=${info.hash} · 行数=${info.rows}`);
      if (info.rows === 0) { log(`  !! 该目录页面无行，整组跳过`); failed += list.length; list.forEach((f) => fails.push({ path: f.path, reason: 'nav-empty' })); continue; }
    }
    for (const f of list) {
      const rel = f.path.slice(base.length).replace(/^\//, '') || f.name;
      const dest = path.join(destDir, rel);
      if (opts.skipExisting && fs.existsSync(dest) && fs.statSync(dest).size === f.size) {
        skipped++; log(`  skip  ${rel}（本地已存在且大小一致）`); continue;
      }
      const r = await downloadRow(ctx, page, f, dest);
      if (r.ok) { done++; bytes += r.size; log(`  ok    ${rel}  ${r.size}B`); }
      else { failed++; fails.push({ path: f.path, reason: r.reason }); log(`  FAIL  ${rel}  (${r.reason}${r.got !== undefined ? ` got=${r.got} want=${r.want}` : ''})`); }
    }
  }
  log(`批量下载结果: 成功 ${done} · 跳过 ${skipped} · 失败 ${failed} · 共 ${(bytes / 1048576).toFixed(2)} MB`);
  if (fails.length) fails.slice(0, 10).forEach((x) => log('  失败: ' + JSON.stringify(x)));
  return { ok: failed === 0, total: files.length, done, skipped, failed, fails };
};

// ---------------- 上传 ----------------
const uploadFile = async (ctx, page, localPath, remoteDir, force) => {
  if (!fs.existsSync(localPath)) { log('!! 本地文件不存在: ' + localPath); return { ok: false, reason: 'no-local' }; }
  const baseName = path.basename(localPath);
  const localSize = fs.statSync(localPath).size;
  log(`上传 · ${baseName} · ${localSize} 字节 → 网盘 ${remoteDir}`);

  const before = await apiList(page, remoteDir);
  log(`目标目录现有 ${before.list.length} 项`);
  const clash = before.list.find((f) => f.name === baseName);
  if (clash && !force) {
    log(`!! 已存在同名条目: ${clash.name} (${clash.size} 字节) —— 默认拒绝上传以免产生重复文件`);
    log('   确认要传（会产生"xxx(1).pdf"这类副本）请加 --force');
    return { ok: false, reason: 'conflict' };
  }
  if (clash) log(`!! --force 已指定，继续上传（注意：可能产生副本而非覆盖）`);

  const input = page.locator('input[type=file][name=html5uploader]').first();
  if (!(await input.count())) { log('!! 未找到上传 input'); return { ok: false, reason: 'no-input' }; }
  await input.setInputFiles(localPath);
  log('  已注入文件，开始轮询 /api/list 验证 …');

  const t0 = Date.now();
  let ok = null, seen = null;
  while (Date.now() - t0 < 180000) {
    await page.waitForTimeout(3000);
    let cur;
    try { cur = await apiList(page, remoteDir); } catch { continue; }
    const dt = Math.round((Date.now() - t0) / 1000);
    const hit = cur.list.find((f) => f.name === baseName);
    if (hit) {
      seen = hit;
      log(`  [${dt}s] 已出现: ${hit.name} size=${hit.size} (期望 ${localSize}) 一致=${hit.size === localSize}`);
      if (hit.size === localSize) { ok = hit; break; }
    } else if (dt % 15 < 3) log(`  [${dt}s] 尚未出现…`);
  }

  const panel = await page.evaluate(() => {
    const el = document.querySelector('[class*=upload-dialog],[class*=transfer],[class*=nd-upload]');
    return el ? (el.innerText || '').replace(/\s+/g, ' ').slice(0, 200) : '(无上传面板)';
  });
  log('上传面板: ' + panel);

  if (ok) { log(`✔ 上传验证通过: ${ok.name} · ${ok.size} 字节 · fs_id=${ok.fs_id}`); return { ok: true, meta: ok }; }
  if (seen) { log(`!! 出现但大小不符: ${seen.size} vs ${localSize}`); return { ok: false, reason: 'size-mismatch' }; }
  log('!! 超时未见该文件'); return { ok: false, reason: 'timeout' };
};

// 建单个远端目录（内部接口 /api/create?isdir=1）
const createDir = async (page, remotePath) => {
  const tok = await getToken(page);
  if (!tok) return { ok: false, reason: 'no-token' };
  return page.evaluate(async ({ p, tok }) => {
    const q = new URLSearchParams({ bdstoken: tok, app_id: '250528', web: '1', clienttype: '0', channel: 'chunlei' }).toString();
    const body = new URLSearchParams({ path: p, isdir: '1', rtype: '1', bdstoken: tok, channel: 'chunlei', app_id: '250528', web: '1', clienttype: '0' }).toString();
    const r = await fetch('/api/create?' + q, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    let j = null; try { j = JSON.parse(await r.text()); } catch {}
    const errno = j ? j.errno : null;
    return { ok: errno === 0 && !!j, status: r.status, errno, path: j ? j.path : null, raw: JSON.stringify(j).slice(0, 220) };
  }, { p: remotePath, tok });
};

// 确保远端目录存在（逐级）。
// ⚠️ 红线：百度对**已存在**的同名目录不报错，而是**自动加时间戳改名**（实测：
//    在 /X 已存在时再 create /X 会得到 /X_20260930_083449）。所以绝不能盲目 create，
//    必须先查父目录；并且 create 后要**核对返回的 path 等于请求的 path**，被改名就是冲突。
const ensureRemoteDir = async (page, remotePath) => {
  const norm = '/' + String(remotePath).split('/').filter(Boolean).join('/');
  if (norm === '/') return { ok: true };
  const segs = norm.split('/').filter(Boolean);
  let cur = '';
  for (const s of segs) {
    const parent = cur || '/';
    const target = parent === '/' ? '/' + s : parent + '/' + s;
    const r = await apiList(page, parent);
    if (r.errno !== 0) return { ok: false, reason: 'list-failed', dir: parent, errno: r.errno };
    if (r.list.some((f) => f.isdir && f.name === s)) { cur = target; continue; }
    const c = await createDir(page, target);
    if (!c.ok || c.errno !== 0) return { ok: false, reason: 'mkdir-failed', dir: target, raw: c.raw };
    if (c.path !== target) return { ok: false, reason: 'mkdir-renamed', want: target, got: c.path };
    log(`  已建目录 ${target}`);
    cur = target;
  }
  return { ok: true };
};

// 把单个本地文件上传到指定远端目录，并**核对落地文件名完全相等**
// （百度遇同名会改名为 xxx_YYYYMMDD_HHMMSS.ext，静默接受就等于文件被改名了）
const uploadOneToDir = async (page, localPath, remoteDir, baseName, localSize) => {
  const input = page.locator('input[type=file][name=html5uploader]').first();
  if (!(await input.count())) return { ok: false, reason: 'no-input' };
  await input.setInputFiles(localPath);
  const stem = baseName.replace(/(\.[^.]+)$/, '');
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    await page.waitForTimeout(2500);
    let r; try { r = await apiList(page, remoteDir); } catch { continue; }
    const hit = r.list.find((f) => !f.isdir && f.name === baseName);
    if (hit && hit.size === localSize) return { ok: true, size: hit.size };
    if (hit) return { ok: false, reason: 'size-mismatch', got: hit.size, want: localSize };
    const renamed = r.list.find((f) => !f.isdir && f.name !== baseName && f.name.startsWith(stem) && /\d{8}_\d{6}/.test(f.name));
    if (renamed) return { ok: false, reason: 'renamed-by-baidu', got: renamed.name };
  }
  return { ok: false, reason: 'timeout' };
};

// 批量上传本地目录，保持相对结构
const uploadDir = async (ctx, page, localDir, remoteRoot, opts = {}) => {
  if (!fs.existsSync(localDir) || !fs.statSync(localDir).isDirectory()) { log('!! 本地目录不存在: ' + localDir); return { ok: false, reason: 'no-local-dir' }; }
  const root = '/' + String(remoteRoot || '/').split('/').filter(Boolean).join('/');
  const files = walkLocal(localDir);
  log(`批量上传 · 本地=${localDir} · 远端=${root} · 文件数=${files.length}`);
  if (!files.length) { log('本地目录里没有文件'); return { ok: true, total: 0, done: 0, skipped: 0, failed: 0 }; }

  // 收集需要存在的远端目录（含根），浅到深建
  const need = new Set([root]);
  for (const f of files) {
    const segs = f.rel.split('/'); segs.pop();
    let acc = root === '/' ? '' : root;
    for (const s of segs) { acc = acc + '/' + s; need.add(acc); }
  }
  const sorted = [...need].sort((a, b) => a.split('/').length - b.split('/').length);
  log(`需要 ${sorted.length} 个远端目录，逐个确保存在（先查后建）`);
  for (const d of sorted) {
    const r = await ensureRemoteDir(page, d);
    if (!r.ok) { log(`!! 目录准备失败: ${d} → ${JSON.stringify(r)}`); return { ok: false, reason: 'mkdir', dir: d, detail: r }; }
  }

  let done = 0, skipped = 0, failed = 0, bytes = 0;
  const fails = [];
  let cur = null;
  for (const f of files) {
    const segs = f.rel.split('/'); const name = segs.pop();
    const remoteDir = (root === '/' ? '' : root) + (segs.length ? '/' + segs.join('/') : '') || '/';
    const target = (remoteDir === '/' ? '' : remoteDir) + '/' + name;

    // 查重：百度不覆盖，同名会改名为副本
    const cur_ = await apiList(page, remoteDir);
    const exist = cur_.list.find((x) => !x.isdir && x.name === name);
    if (exist) {
      if (exist.size === f.size) { skipped++; log(`  skip  ${f.rel}（远端已有同名同大小）`); continue; }
      if (!opts.force) { skipped++; log(`  skip  ${f.rel}（远端已有同名但大小不同 ${exist.size}≠${f.size}；要传请加 --force，百度会生成改名副本）`); continue; }
      log(`  !! ${f.rel} 远端已有同名，--force 继续（百度可能改名为副本）`);
    }

    if (remoteDir !== cur) {
      const info = await gotoRemoteDir(page, remoteDir);
      cur = remoteDir;
      log(`  进入 ${remoteDir} · 行数=${info.rows}`);
      if (info.rows === 0) { failed++; fails.push({ path: target, reason: 'nav-empty' }); log(`  FAIL  ${f.rel}（目录页无行）`); continue; }
    }

    const r = await uploadOneToDir(page, f.abs, remoteDir, name, f.size);
    if (r.ok) { done++; bytes += r.size; log(`  ok    ${f.rel}  ${r.size}B`); }
    else { failed++; fails.push({ path: target, reason: r.reason, got: r.got }); log(`  FAIL  ${f.rel}  (${r.reason}${r.got ? ' → ' + r.got : ''})`); }
  }
  log(`批量上传结果: 成功 ${done} · 跳过 ${skipped} · 失败 ${failed} · 共 ${(bytes / 1048576).toFixed(2)} MB`);
  if (fails.length) fails.slice(0, 10).forEach((x) => log('  失败: ' + JSON.stringify(x)));
  return { ok: failed === 0, total: files.length, done, skipped, failed, fails };
};

// ---------------- 分享 ----------------
// 提取码字符集：剔除 i l o 0 1 —— 这些字符在多数 UI 字体里视觉易混
// 教训：曾用含数字 1 的随机码（nrj1），用户把 1 看成小写 l 导致「提取码错误」。
//       机器随机不等于人类可读，生成给人抄写的码必须考虑可读性。
const SAFE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const rndPwd = () => Array.from({ length: 4 }, () => SAFE_CHARS[Math.floor(Math.random() * SAFE_CHARS.length)]).join('');

// 取 bdstoken（/api/* 与 /share/set 都靠它鉴权；/api/list 亦然）
const getToken = async (page) =>
  page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const j = await (await fetch('/api/gettemplatevariable?' + q({ clienttype: 0, app_id: 250528, web: 1, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    return (j && j.result && j.result.bdstoken) || '';
  });

// 创建分享：走内部接口 POST /share/set（/api/share/set 与 /api/share/pset 都是 404）
// 按 fs_id 直接创建分享（批量场景用，避免再按名字二次解析造成歧义）
const shareByFsid = async (page, fsid, name, period, pwdArg) => {
  const pwd = pwdArg || rndPwd();
  const tok = await getToken(page);
  if (!tok) { log('!! 未取到 bdstoken'); return { ok: false, reason: 'no-token' }; }

  const res = await page.evaluate(async ({ fsid, period, pwd, tok }) => {
    const q = new URLSearchParams({ clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok }).toString();
    const body = new URLSearchParams({ fid_list: JSON.stringify([fsid]), period: String(period), pwd, channel: 'chunlei', schannel: '4' }).toString();
    const r = await fetch('/share/set?' + q, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return { status: r.status, raw: (await r.text()).slice(0, 900) };
  }, { fsid, period, pwd, tok });

  let j = null;
  try { j = JSON.parse(res.raw); } catch {}
  if (!j || j.errno !== 0 || !(j.link || j.shorturl)) {
    log(`!! 创建失败 HTTP ${res.status} ${j ? 'errno=' + j.errno + ' ' + (j.show_msg || '') : res.raw.slice(0, 200)}`);
    return { ok: false, reason: 'api-error', raw: res.raw };
  }
  const link = j.link || 'https://pan.baidu.com/s/' + j.shorturl;
  log(`✔ 已创建: ${link} · 提取码 ${j.pwd || pwd} · shareid=${j.shareid || ''}`);
  return { ok: true, link, pwd: j.pwd || pwd, name, period, shareid: j.shareid, expiretime: j.expiretime };
};

const shareFile = async (page, kw, period, pwdArg, opts = {}) => {
  const picked = pickTarget(await findTargets(page, kw, { dir: opts.dir }), kw);
  if (!picked.ok) return { ok: false, reason: picked.reason || 'not-found' };
  const meta = picked.meta;
  log(`分享 · ${meta.name} · fs_id=${meta.fs_id} · ${meta.path} · 有效期=${period}(${period === '0' ? '永久' : period + '天'})`);
  return shareByFsid(page, meta.fs_id, meta.name, period, pwdArg);
};

// 单次匿名探针：用给定提取码访问分享链接，返回是否通过
// 单次匿名探针：用给定提取码访问分享链接，返回是否通过。
// 接受外部 browser，便于批量分享时复用同一个浏览器实例（N 个链接不必开 N 次浏览器）。
const probeShareIn = async (b, link, code) => {
  {
    const c = await b.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
    const p = await c.newPage();
    let verifyErrno = null, listOk = false, listTitle = '';
    p.on('response', async (resp) => {
      const u = resp.url();
      try {
        if (/\/share\/verify/.test(u)) verifyErrno = JSON.parse(await resp.text()).errno;
        if (/\/share\/list/.test(u)) { const j = JSON.parse(await resp.text()); listOk = j.errno === 0; listTitle = j.title || ''; }
      } catch {}
    });
    await p.goto(link, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForTimeout(6000);
    const inp = p.locator('input[placeholder*=提取码], input[type=text]').first();
    if (await inp.count()) {
      await inp.click({ timeout: 8000 });
      await p.keyboard.type(code, { delay: 130 });   // 须真实键盘输入：fill()+点按钮在 SPA 里不生效
      await p.waitForTimeout(600);
      await p.keyboard.press('Enter');
    }
    await p.waitForTimeout(10000);
    const advanced = !/\/share\/init/.test(p.url());
    const title = await p.title();
    await p.screenshot({ path: path.join(SHOTS, `share-probe-${code}.png`), timeout: 20000 }).catch(() => {});
    return { advanced, verifyErrno, listOk, listTitle, title, url: p.url() };
  }
};

const probeShare = async (link, code) => {
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try { return await probeShareIn(b, link, code); } finally { await b.close(); }
};

// 批量分享：目录内每个文件建一条分享，逐条匿名验证；反向对照只跑一次（验证器自检）
const shareDir = async (page, remoteDir, opts = {}) => {
  const { files, errors } = await walkRemote(page, remoteDir, !!opts.recursive);
  const period = String(opts.period || 7);
  log(`批量分享 · 目录=${remoteDir}${opts.recursive ? ' · 递归' : ''} · 文件 ${files.length} 个 · 有效期=${period}(${period === '0' ? '永久' : period + '天'})`);
  if (errors.length) log(`  !! ${errors.length} 个目录列举失败`);
  files.forEach((f, i) => { if (i < 40) log(`   - ${f.path}  (${(f.size / 1048576).toFixed(2)}MB)`); });
  if (files.length > 40) log(`   … 共 ${files.length} 个`);
  if (!files.length) return { ok: true, total: 0, created: 0 };

  // 安全闸：批量分享会一次性产生多条【对外可见】的链接，必须显式确认
  if (!opts.yes) {
    log(`!! 这会创建 ${files.length} 条对外可见的分享链接（默认 ${period} 天）。`);
    log('!! 确认无误后加 --yes 再执行；本命令是幂等无关的，重复执行会重复创建。');
    return { ok: false, reason: 'need-confirm', planned: files.length };
  }

  const items = [], failed = [];
  for (const f of files) {
    const r = await shareByFsid(page, f.fs_id, f.name, period, '');
    if (r.ok) items.push({ name: r.name, path: f.path, link: r.link, pwd: r.pwd, period, shareid: r.shareid });
    else { failed.push({ path: f.path, reason: r.reason }); log(`  FAIL  ${f.path} (${r.reason})`); }
  }
  if (!items.length) return { ok: false, total: files.length, created: 0, failed };

  log(`=== 匿名验证 ${items.length} 条（复用同一浏览器；反向对照跑一次）===`);
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  let negOk = false;
  try {
    const neg = await probeShareIn(b, items[0].link, 'zzzz');
    negOk = !neg.advanced;
    log(`  [反向对照] 错码是否被拒 = ${negOk}${negOk ? '' : '  !! 验证器不可信，本次结论作废'}`);
    for (const it of items) {
      const pos = await probeShareIn(b, it.link, it.pwd);
      const want = it.name.replace(/\.[a-z0-9]+$/i, '');
      it.verified = pos.advanced && pos.listOk && (!want || (pos.listTitle || '').includes(want));
      it.title = pos.listTitle || pos.title;
      log(`  ${it.verified ? 'ok  ' : 'FAIL'} ${it.name} → ${it.link} (${it.pwd})`);
    }
  } finally { await b.close(); }

  // 产出可粘贴的清单
  const okCount = items.filter((x) => x.verified).length;
  const md = [
    `# 分享清单（${new Date().toISOString()}）`,
    `目录: ${remoteDir} · 有效期: ${period === '0' ? '永久' : period + '天'} · 反向对照: ${negOk ? '通过' : '失败'}`,
    '',
    ...items.map((x) => `- ${x.name}\n  - 链接: ${x.link}\n  - 提取码: ${x.pwd}\n  - 匿名验证: ${x.verified ? '通过' : '未通过'}`),
  ].join('\n');
  const outMd = path.join(ROOT, 'share-list.md');
  const outJson = path.join(ROOT, 'share-list.json');
  fs.writeFileSync(outMd, md, 'utf8');
  fs.writeFileSync(outJson, JSON.stringify({ remoteDir, period, negOk, items, failed }, null, 2), 'utf8');

  log(`批量分享结果: 创建 ${items.length} · 匿名验证通过 ${okCount}/${items.length} · 失败 ${failed.length}`);
  log(`清单 -> ${outMd} · ${outJson}`);
  return { ok: negOk && okCount === items.length, total: files.length, created: items.length, okCount, negOk, failed, items };
};

// 匿名访客验证 —— 带反向对照。
// 反向对照的意义：若错码也能进入，说明验证器失效，正向"通过"毫无意义。
// 教训：曾用 body.innerText 找文件名导致假阴性（文件名在 <title> 与 /share/list 响应里）。
const verifyShare = async (link, pwd, wantName) => {
  log('=== 匿名访客验证（无登录 cookie）· 含反向对照 ===');
  const pos = await probeShare(link, pwd);
  log(`  [正向] code=${pwd} 前进=${pos.advanced} listOk=${pos.listOk} title=${pos.title}`);
  const neg = await probeShare(link, 'zzzz');
  log(`  [反向] code=zzzz 前进=${neg.advanced} verify_errno=${neg.verifyErrno} title=${neg.title}`);

  const negOk = !neg.advanced;                                  // 错码必须被拒
  const want = wantName.replace(/\.[a-z0-9]+$/i, '');
  const posOk = pos.advanced && pos.listOk && (!want || (pos.listTitle || '').includes(want));

  log(`  反向对照（错码被拒）= ${negOk}   正向（对码通过）= ${posOk}`);
  if (!negOk) log('  !! 反向对照失败：错码也能进入 → 验证器不可信，本次结论作废');
  return { ok: posOk && negOk, pos, neg, negOk };
};

// ---------------- 分享管理 ----------------

// 取全部分享记录（分页 + 按 shareId 去重）。
// ⚠️ 服务端 count 会随时间变小（百度自动清理过久的分享记录），所以必须分页取全，
//    不能假设 num=100 一次就拿到所有。
// 服务器时间（毫秒）。⚠️ 剩余天数**必须**以服务器时间为基准：
// /share/record 的响应里**没有** server_time，而分享的到期时间戳是服务器侧的，
// 拿本机 Date.now() 去减，时钟一有偏差就会把"还有几天"算错（评测对照组就因此一度把
// 7 天后到期的分享误判成"已失效"）。基准时间取自 /api/gettemplatevariable 的 servertime。
let SRV_NOW_MS = Date.now();
let SRV_TIME_SRC = 'local';

const fetchShares = async (page) =>
  page.evaluate(async () => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1, channel: 'chunlei' };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken', 'servertime']) }), { credentials: 'include' })).json();
    const tok = (tv && tv.result && tv.result.bdstoken) || '';
    const srv = tv && tv.result && tv.result.servertime ? Number(tv.result.servertime) : 0;
    const seen = new Set(), out = [];
    let count = 0;
    for (let p = 1; p <= 20; p++) {
      const j = await (await fetch('/share/record?' + q({ ...base, bdstoken: tok, num: 100, page: p, order: 'ctime', desc: 1, is_batch: 1 }), { credentials: 'include' })).json();
      if (j.errno !== 0) return { errno: j.errno, msg: j.show_msg || '', list: out, count, pages: p - 1, srv };
      count = j.count || count;
      const batch = j.list || [];
      let fresh = 0;
      batch.forEach((x) => { if (!seen.has(x.shareId)) { seen.add(x.shareId); out.push(x); fresh++; } });
      if (!batch.length || fresh === 0 || out.length >= count) break;
    }
    return { errno: 0, count, list: out, srv };
  });

// ⚠️ 分享的「死」有两种（实测 43 条里 26 条已死），**都不能算永久**：
//   ① 已过期：expiredType === -1（typicalPath 被改写成 "分享已过期"）
//   ② 源文件被删：typicalPath 变成占位文案 "分享的文件已被删除"（**不以 / 开头**）
// **绝不能用 `lastExpireTime === 0` 判「永久」**——①②两种死的 lastExpireTime 也都是 0。
//
// ⚠️ 也**不能用 `typicalCategory === -1`** 判死：实测它同时出现在"已过期""源文件被删"
//    和 **5 条正常记录**（例如 /3-图片/2025年8月陈诗玥写真）里，作为判据会引入假阳性。
//    唯一可靠的「源文件被删」判据是 **typicalPath 不以 / 开头**。
const expState = (x) => {
  const p = x.typicalPath || '';
  if (x.expiredType === -1 || p === '分享已过期') return { kind: 'expired', text: '已失效(过期)', daysLeft: null };
  if (!p.startsWith('/')) return { kind: 'dead', text: '已失效(源文件被删)', daysLeft: null, note: p };
  if (!x.lastExpireTime) return { kind: 'forever', text: '永久有效', daysLeft: null };
  const daysLeft = Math.floor((x.lastExpireTime * 1000 - SRV_NOW_MS) / 86400000);
  if (daysLeft < 0) return { kind: 'expired', text: `已过期 ${-daysLeft} 天`, daysLeft };
  return { kind: 'active', text: `剩 ${daysLeft} 天`, daysLeft };
};

const listShares = async (page, opts = {}) => {
  const r = await fetchShares(page);
  if (r.errno !== 0) { log(`!! /share/record errno=${r.errno} ${r.msg}`); return { ok: false, reason: 'api-error', errno: r.errno }; }
  log(`我的分享 · 服务端 count=${r.count} · 本次取回 ${r.list.length} 条`);
  // 用服务器时间做基准（取不到才退回本机时钟，并明确告知）
  if (r.srv) { SRV_NOW_MS = r.srv * 1000; SRV_TIME_SRC = 'server'; }
  else { SRV_NOW_MS = Date.now(); SRV_TIME_SRC = 'local'; }
  log(`时间基准 = ${SRV_TIME_SRC === 'server' ? '服务器 servertime' : '⚠️ 本机时钟（未取到 servertime，天数可能有偏差）'}`);
  let list = r.list;
  if (opts.expiring) {
    const cut = (SRV_NOW_MS + opts.expiring * 86400000) / 1000;
    list = list.filter((x) => x.lastExpireTime && x.lastExpireTime <= cut);
    log(`筛选：${opts.expiring} 天内将过期 → ${list.length} 条`);
  }
  if (opts.invalid) {
    list = list.filter((x) => { const k = expState(x).kind; return k !== 'active' && k !== 'forever'; });
    log(`筛选：已失效/已过期 → ${list.length} 条`);
  }
  if (opts.limit) list = list.slice(0, opts.limit);

  log('序号  状态              浏览  提取码  文件 / 链接');
  list.forEach((x, i) => {
    const e = expState(x);
    log(`${String(i + 1).padStart(3)}.  ${e.text.padEnd(12)}  ${String(x.vCnt || 0).padStart(4)}  ${(x.passwd || '-').padEnd(6)}  ${x.typicalPath || '(无路径)'}`);
    log(`      ${x.shortlink}   shareId=${x.shareId}  expiredType=${x.expiredType}  ${x.oriExpiredType === 0 ? '(永久)' : `(原设 ${x.oriExpiredType}天)`}`);
  });
  const stat = list.reduce((a, x) => { const k = expState(x).kind; a[k] = (a[k] || 0) + 1; return a; }, {});
  log(`小计: 有效 ${stat.active || 0} · 永久 ${stat.forever || 0} · 已失效 ${(stat.expired || 0) + (stat.dead || 0)}（过期 ${stat.expired || 0} + 源文件被删 ${stat.dead || 0}）`);
  if (!list.length) log('（无匹配记录）');

  // ⚠️ 快照必须写**全量**（r.list），不能写筛选后的 list：否则 `--expiring` 会静默把快照
  // 覆盖成只剩几条，后续对账拿到的是残缺数据（这个 bug 是评测对照组发现的）。
  const outJson = path.join(ROOT, 'shares.json');
  fs.writeFileSync(outJson, JSON.stringify({
    at: new Date().toISOString(), count: r.count,
    total: r.list.length, filtered: list.length,
    list: r.list,                                  // 全量
    filteredList: (list.length !== r.list.length) ? list : undefined,  // 本次筛选结果（若有）
  }, null, 2), 'utf8');
  log(`全量记录 -> ${outJson}（list=全部 ${r.list.length} 条${list.length !== r.list.length ? `，filteredList=本次筛选 ${list.length} 条` : ''}）`);
  return { ok: true, count: r.count, total: r.list.length, filtered: list.length, list };
};

// 撤销分享。默认只做计划；多条需 --yes。执行后**独立验证**（重新拉列表 + 抽验链接确已失效）
const cancelShares = async (page, ids, opts = {}) => {
  // 注意顺序：先处理 --expired（它自己会去查列表），再要求显式 id
  if (!ids.length && !opts.expired) { log('!! 需要显式给出 shareId（数字）；为避免误删，不支持通配或按时间批量。'); return { ok: false, reason: 'no-ids' }; }
  let targets = [];
  if (opts.expired) {
    const r = await fetchShares(page);
    targets = r.list.filter((x) => expState(x).kind === 'expired' || x.status !== 0);
    log(`--expired：已失效/已过期共 ${targets.length} 条`);
  } else {
    const r = await fetchShares(page);
    const miss = ids.filter((id) => !r.list.some((x) => String(x.shareId) === String(id)));
    targets = ids.map((id) => r.list.find((x) => String(x.shareId) === String(id))).filter(Boolean);
    if (miss.length) log(`!! 不在你的分享列表里（跳过）: ${miss.join(', ')}`);
  }
  if (!targets.length) { log('没有可撤销的记录'); return { ok: false, reason: 'none-found' }; }

  log(`将撤销 ${targets.length} 条（对方手上的链接会立即失效）：`);
  targets.slice(0, 20).forEach((x) => log(`   - ${x.typicalPath} · ${x.shortlink} · 提取码 ${x.passwd} · 浏览 ${x.vCnt || 0}`));
  if (targets.length > 20) log(`   … 共 ${targets.length} 条`);

  if (targets.length > 1 && !opts.yes) {
    log('!! 撤销多条会让别人手上的链接批量失效。确认后加 --yes 再执行。');
    return { ok: false, reason: 'need-confirm', planned: targets.length };
  }

  const idsToCancel = targets.map((x) => x.shareId);
  const res = await page.evaluate(async (ids) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1, channel: 'chunlei' };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = (tv && tv.result && tv.result.bdstoken) || '';
    const r = await fetch('/share/cancel?' + q({ ...base, bdstoken: tok }), {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'shareid_list=[' + ids.join(',') + ']',
    });
    return { status: r.status, raw: (await r.text()).slice(0, 300) };
  }, idsToCancel);
  log('撤销接口响应: ' + res.raw);

  // ---- 独立验证：不要采信 errno:0 ----
  const after = await fetchShares(page);
  const stillThere = idsToCancel.filter((id) => after.list.some((x) => String(x.shareId) === String(id)));
  log(`复核：列表里仍存在的 = ${stillThere.length ? JSON.stringify(stillThere) : '无'}`);

  const first = targets[0];
  const chk = await checkShareDead(first.shortlink);
  log(`抽验链接 ${first.shortlink} → ${chk.dead ? '已失效 ✔' : '仍可访问 !!'}  (${chk.title})`);

  const ok = stillThere.length === 0 && chk.dead;
  log(ok ? '✔ 撤销已验证生效' : '!! 撤销未完全生效');
  return { ok, cancelled: idsToCancel.length, stillThere, linkDead: chk.dead };
};

// 匿名检查某分享链接是否已失效
const checkShareDead = async (link) => {
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try {
    const c = await b.newContext({ userAgent: UA, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1280, height: 900 } });
    const p = await c.newPage();
    await p.goto(link, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await p.waitForTimeout(5000);
    const title = await p.title();
    const text = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 200));
    const dead = /链接不存在|已经被取消|已失效|来晚了/.test(text) || /链接不存在/.test(title);
    return { dead, title, text };
  } finally { await b.close(); }
};

// ---------------- 主流程 ----------------
const run = async (cmd, a1, a2, a3) => {
  // 位置参数（关键词/目标目录/有效期…）要把 --xxx 选项及其取值排除掉
  const argv = process.argv.slice(3);
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--dir', '--ext', '--expiring', '--limit', '--period'].includes(a)) { i++; continue; }  // 这些选项带取值，吃掉以免混进位置参数
    if (a.startsWith('--')) continue;
    pos.push(a);
  }
  a1 = pos[0]; a2 = pos[1]; a3 = pos[2];
  if (cmd === 'login') { log('请运行: node pan-login-headed.cjs 40 5'); return; }

  // 分类合法性在启动浏览器之前就判定：参数错不该先开一个 Chromium 再报错
  const catArg = (cmd === 'list' && a1) ? String(a1).toLowerCase() : 'all';
  if (cmd === 'list' && a1 && !CATEGORY[catArg]) {
    log(`!! 未知分类「${a1}」。可用: ${Object.keys(CATEGORY).join(' / ')}`);
    log('   （图片是独立的 #/timeline 视图，本命令不支持）');
    process.exit(1);
  }

  const ctx = await launch(true);
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (!(await isLoggedIn(ctx))) {
    log('!! 会话已失效，请运行: node pan-login-headed.cjs 40 5');
    await ctx.close(); process.exit(3);
  }
  log('登录态 OK');

  const apis = new Set();
  ctx.on('request', (r) => {
    const u = r.url();
    if (/pan\.baidu\.com\/(api|rest)\//.test(u) && /download|list|create|precreate|rapidupload/.test(u)) {
      apis.add(`${r.method()} ${u.replace(/[?&](sign|bdstoken|access_token)=[^&]*/g, '&$1=***').slice(0, 150)}`);
    }
  });

  const catVal = CATEGORY[catArg];
  await page.goto('https://pan.baidu.com/disk/main#/index?category=' + catVal, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(11000);

  if (cmd === 'verify' || cmd === 'list') {
    if (cmd === 'list') log(`分类 ${catArg}（页面 category=${catVal}）`);
    const files = await readListing(page);
    log(`文件/目录 ${files.length} 项:`);
    files.forEach((f, i) => log(`  ${String(i + 1).padStart(2)}. ${f}`));
    if (cmd === 'verify') {
      await page.screenshot({ path: path.join(SHOTS, 'verify-fresh.png'), timeout: 20000 }).catch(() => {});
      log('截图 -> shots/verify-fresh.png');
      const api = await apiList(page);
      log(`/api/list errno=${api.errno} 共 ${api.list.length} 项（注意：DOM 项数与 /api/list 不等价）`);
      const s = await apiSearch(page, '四方井');
      log(`/api/search 自检 errno=${s.errno} · 召回 ${s.list.length} 条 · 请求 ${s.pages} 页（>1 即去重生效）`);
      [...apis].forEach((a) => log('  接口: ' + a));
    }
    await ctx.close(); process.exit(files.length ? 0 : 4);
  }

  if (cmd === 'search') {
    const dir = '/';   // ⚠️ 实测 dir 只有 '/' 有效：给 /4-工作、/4-工作/、/4-工作/历年项目/ 一律返回 0 条
    // 多关键字：**所有位置参数都是关键字**（空格分隔即可，也可用逗号），AND 语义。
    // 以 / 开头的位置参数视为想传目录，警告并剔除（目录本来就不支持，别让它混进关键字）
    const dirLike = pos.filter((x) => String(x).startsWith('/'));
    if (dirLike.length) log(`!! 忽略目录参数「${dirLike.join(' ')}」：/api/search 只支持 dir=/（给子目录会静默返回 0 条，别据此判断「网盘里没有」）`);
    const kws = parseKws(pos.filter((x) => !String(x).startsWith('/')).join(' '));
    if (!kws.length) { log('用法: node pan.cjs search <关键词...> [--ext=pdf,doc] [--path]   # 多关键字空格/逗号分隔，AND'); await ctx.close(); process.exit(1); }
    const extEq = (process.argv.find((a) => a.startsWith('--ext=')) || '').slice(6);
    const extIdx = process.argv.indexOf('--ext');
    const extFlag = (extEq || (extIdx >= 0 ? process.argv[extIdx + 1] : '') || '').toLowerCase();
    const pathMode = process.argv.includes('--path');
    const res = kws.length === 1 ? await apiSearch(page, kws[0], dir) : await apiSearchMulti(page, kws, dir);
    if (res.errno !== 0) { log(`!! /api/search errno=${res.errno} ${res.msg}`); await ctx.close(); process.exit(6); }
    if (res.capped || res.list.length >= 500) log('  !! 召回撞到服务端 500 条上限——结果**可能不完整**，别据此断言「网盘里没有」。要完备清单用：search-dir <网盘目录> <关键词...>（/api/list 权威遍历，无此限）');
    const all = res.list.filter(pathMode ? (f) => kws.every((k) => f.path.includes(k)) : (f) => !f.isdir && kws.every((k) => f.name.includes(k)));
    // 坑：JS 字符串里的单反斜杠会被吃掉，正则实际变成 /.(pdf)$/（任意字符 + pdf），
    // 于是「abcpdf」这类没有扩展名的文件也会被算成 pdf。必须写双反斜杠才是字面量点号。
    const list = extFlag ? all.filter((f) => new RegExp('\\.(' + extFlag.split(',').join('|') + ')$', 'i').test(f.name)) : all;
    log(`关键词「${kws.join(' ')}」（${kws.length} 个，${kws.length > 1 ? 'AND——文件名需同时含每个词' : '单关键字'}；目录 ${dir}）`);
    log(`  接口召回 ${res.list.length} 条${kws.length > 1 ? `（${kws.length} 词逐词召回后按 path 去重并集，原始合计 ${res.recalledRaw} 条）` : ' —— 分词模糊命中，含路径/内容相关，已按 path 去重'}（请求 ${res.pages} 页）`);
    log(`  → ${pathMode ? '路径' : '文件名'}含全部关键词 ${all.length} 条${extFlag ? `，其中 .${extFlag} 共 ${list.length} 条` : ''}`);
    const byExt = {};
    list.forEach((f) => { const e = (f.name.match(/\.([^.]+)$/) || [, '(无扩展名)'])[1].toLowerCase(); byExt[e] = (byExt[e] || 0) + 1; });
    if (!extFlag) log(`  扩展名分布 ${JSON.stringify(byExt)}`);
    list.forEach((f, i) => log(`  ${String(i + 1).padStart(3)}. ${(f.size / 1048576).toFixed(2)}MB  ${f.path}`));
    const outFile = path.join(ROOT, 'search-result.json');
    fs.writeFileSync(outFile, JSON.stringify({ keyword: kws.join(' '), keywords: kws, dir, ext: extFlag || null, at: new Date().toISOString(), recalled: res.list.length, matched: list.length, files: list, recalledFiles: res.list }, null, 2), 'utf8');
    log(`结果 -> ${outFile}（files = 文件名精确命中，含 fs_id；recalledFiles = 接口原始召回并集）`);
    await ctx.close(); process.exit(list.length ? 0 : 4);
  }

  if (cmd === 'search-dir') {
    if (pos.length < 2) { log('用法: node pan.cjs search-dir <网盘目录> <关键词...> [--ext=pdf,doc] [--path]'); await ctx.close(); process.exit(1); }
    const dirArg = pos[0];
    const kws = parseKws(pos.slice(1).join(' '));
    const extEq = (process.argv.find((a) => a.startsWith('--ext=')) || '').slice(6);
    const extIdx = process.argv.indexOf('--ext');
    const extFlag = (extEq || (extIdx >= 0 ? process.argv[extIdx + 1] : '') || '').toLowerCase();
    const pathMode = process.argv.includes('--path');
    log(`权威遍历 ${dirArg}（/api/list 递归，**不依赖搜索索引、无 500 召回上限**）· 关键词「${kws.join(' ')}」（AND）`);
    const t0 = Date.now();
    const { files, dirs, errors } = await walkRemote(page, dirArg, true);
    log(`  遍历完成: ${dirs.length} 个子目录 · ${files.length} 个文件 · 耗时 ${Math.round((Date.now() - t0) / 1000)}s${errors.length ? ` · ⚠ ${errors.length} 个目录列举失败` : ''}`);
    errors.slice(0, 5).forEach((e) => log(`    失败: ${JSON.stringify(e)}`));
    const all = files.filter(pathMode ? (f) => kws.every((k) => f.path.includes(k)) : (f) => kws.every((k) => f.name.includes(k)));
    const list = extFlag ? all.filter((f) => new RegExp('\\.(' + extFlag.split(',').join('|') + ')$', 'i').test(f.name)) : all;
    log(`  → ${pathMode ? '路径' : '文件名'}含全部关键词 ${all.length} 条${extFlag ? `，其中 .${extFlag} 共 ${list.length} 条` : ''}`);
    list.forEach((f, i) => log(`  ${String(i + 1).padStart(3)}. ${(f.size / 1048576).toFixed(2)}MB  ${f.path}`));
    const outFile = path.join(ROOT, 'search-dir-result.json');
    fs.writeFileSync(outFile, JSON.stringify({ dir: dirArg, keywords: kws, ext: extFlag || null, at: new Date().toISOString(), walkedDirs: dirs.length, walkedFiles: files.length, matched: list.length, files: list, errors }, null, 2), 'utf8');
    log(`结果 -> ${outFile}`);
    await ctx.close(); process.exit(list.length ? 0 : 4);
  }

  if (cmd === 'resolve') {
    if (!a1) { log('用法: node pan.cjs resolve <名称关键词>'); await ctx.close(); process.exit(1); }
    const picked = pickTarget(await findTargets(page, a1, {}), a1);
    if (picked.ok) log(`✔ 目标: ${picked.meta.name} · ${picked.meta.size} 字节 · fs_id=${picked.meta.fs_id} · ${picked.meta.path}`);
    await ctx.close(); process.exit(picked.ok ? 0 : 5);
  }

  if (cmd === 'download') {
    if (!a1) { log('用法: node pan.cjs download <名称关键词> [目标目录]'); await ctx.close(); process.exit(1); }
    const res = await downloadFile(ctx, page, a1, a2 || path.join(ROOT, 'downloads'));
    await ctx.close(); process.exit(res && res.ok ? 0 : 6);
  }

  if (cmd === 'download-dir') {
    if (!a1) { log('用法: node pan.cjs download-dir <网盘目录> [本地目标目录] [--recursive] [--skip-existing]'); await ctx.close(); process.exit(1); }
    const opts = { recursive: process.argv.includes('--recursive'), skipExisting: process.argv.includes('--skip-existing') };
    const leaf = path.basename(a1.replace(/\/+$/, '')) || 'root';
    const dest = a2 || path.join(ROOT, 'downloads', leaf);
    const res = await downloadDir(ctx, page, a1, dest, opts);
    await ctx.close(); process.exit(res.ok ? 0 : 6);
  }

  if (cmd === 'upload') {
    if (!a1) { log('用法: node pan.cjs upload <本地文件> [网盘目录] [--force]'); await ctx.close(); process.exit(1); }
    const force = process.argv.includes('--force');
    const remoteDir = (a2 && a2 !== '--force') ? a2 : '/';
    const res = await uploadFile(ctx, page, a1, remoteDir, force);
    await page.screenshot({ path: path.join(SHOTS, 'upload-after.png'), timeout: 20000 }).catch(() => {});
    if (res.ok) { log('--- 上传链路接口 ---'); [...apis].forEach((a) => log('  ' + a)); }
    await ctx.close();
    process.exit(res.ok ? 0 : (res.reason === 'conflict' ? 7 : 6));
  }

  if (cmd === 'upload-dir') {
    if (!a1) { log('用法: node pan.cjs upload-dir <本地目录> [网盘目标目录] [--force]'); await ctx.close(); process.exit(1); }
    const opts = { force: process.argv.includes('--force') };
    const res = await uploadDir(ctx, page, a1, a2 || '/', opts);
    await page.screenshot({ path: path.join(SHOTS, 'upload-dir-after.png'), timeout: 20000 }).catch(() => {});
    await ctx.close(); process.exit(res.ok ? 0 : 6);
  }

  // 取 --opt=值 或 --opt 值 两种写法的取值
  const flagVal = (name) => {
    const eq = process.argv.find((x) => x.startsWith(name + '='));
    if (eq) return eq.slice(name.length + 1);
    const i = process.argv.indexOf(name);
    return i >= 0 ? (process.argv[i + 1] || '') : '';
  };

  if (cmd === 'shares') {
    const res = await listShares(page, {
      expiring: Number(flagVal('--expiring')) || 0,
      invalid: process.argv.includes('--invalid'),
      limit: Number(flagVal('--limit')) || 0,
    });
    await ctx.close(); process.exit(res.ok ? 0 : 6);
  }

  if (cmd === 'share-cancel') {
    const nums = pos.filter((x) => /^\d+$/.test(x));
    const res = await cancelShares(page, process.argv.includes('--expired') ? [] : nums, {
      yes: process.argv.includes('--yes'),
      expired: process.argv.includes('--expired'),
    });
    await ctx.close();
    if (res.reason === 'need-confirm') process.exit(9);
    process.exit(res.ok ? 0 : 6);
  }

  if (cmd === 'share-dir') {
    if (!a1) { log('用法: node pan.cjs share-dir <网盘目录> [--period=7] [--recursive] [--yes]'); await ctx.close(); process.exit(1); }
    const pArg = (process.argv.find((x) => x.startsWith('--period=')) || '').slice(9);
    const pIdx = process.argv.indexOf('--period');
    const opts = {
      period: pArg || (pIdx >= 0 ? process.argv[pIdx + 1] : '') || '7',
      recursive: process.argv.includes('--recursive'),
      yes: process.argv.includes('--yes'),
    };
    const res = await shareDir(page, a1, opts);
    await ctx.close();
    if (res.reason === 'need-confirm') process.exit(9);
    process.exit(res.ok ? 0 : 6);
  }

  if (cmd === 'share') {
    if (!a1) { log('用法: node pan.cjs share <名称关键词> [有效期 1|7|30|365|0] [提取码]'); await ctx.close(); process.exit(1); }
    const period = a2 || '7';
    const res = await shareFile(page, a1, period, a3 || '');
    await page.screenshot({ path: path.join(SHOTS, 'share-after.png'), timeout: 20000 }).catch(() => {});
    await ctx.close();
    if (!res.ok) process.exit(6);
    const v = await verifyShare(res.link, res.pwd, res.name);
    fs.writeFileSync(path.join(ROOT, 'share-result.json'),
      JSON.stringify({ ...res, anonVerified: v.ok, createdAt: new Date().toISOString() }, null, 2), 'utf8');
    log('结果 -> share-result.json');
    if (v.ok) { log(`✔✔ 分享已验证可用: ${res.link}  提取码: ${res.pwd}`); process.exit(0); }
    log('!! 分享已创建但匿名验证未通过'); process.exit(8);
  }

  log('未知命令: ' + cmd);
  await ctx.close(); process.exit(1);
};

run(process.argv[2] || 'verify', process.argv[3], process.argv[4], process.argv[5]).catch((e) => {
  console.error('[pan] FAILED:', e && e.message);
  process.exit(1);
});
