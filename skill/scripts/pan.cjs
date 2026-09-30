// 百度网盘 · 统一入口
//   node pan.cjs verify                             # 验证登录态是否还在（不扫码）+ 抓接口
//   node pan.cjs list [分类]                         # 列文件；分类 all(默认)/video/audio/doc/other/bt（图片不支持，见下）
//   node pan.cjs search <关键词> [--ext=pdf] [--path] # 全盘搜索（/api/search 递归 + 本地精确过滤）
//   node pan.cjs resolve <名称关键词>            # 只解析目标文件（打印路径/fs_id，不做任何改动）
//   node pan.cjs download <名称关键词> [目标目录]       # 下载（含大小与文件头校验）
//   node pan.cjs upload <本地文件> [网盘目录] [--force] # 上传（默认拒绝同名覆盖，上传后独立验证）
//   node pan.cjs share <名称关键词> [有效期] [提取码]    # 分享（创建后自动做匿名访客验证，含反向对照）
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

// /api/list 权威元数据（不需 sign，只要 bdstoken）；dir 默认根目录
const apiList = async (page, dir = '/') =>
  page.evaluate(async (dir) => {
    const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const base = { clienttype: 0, app_id: 250528, web: 1 };
    const tv = await (await fetch('/api/gettemplatevariable?' + q({ ...base, fields: JSON.stringify(['bdstoken']) }), { credentials: 'include' })).json();
    const tok = tv?.result?.bdstoken || '';
    const j = await (await fetch('/api/list?' + q({ ...base, dir, order: 'name', desc: '0', showempty: '0', page: '1', num: '500', bdstoken: tok }), { credentials: 'include' })).json();
    return { errno: j.errno, list: (j.list || []).map((f) => ({ name: f.server_filename, size: f.size, fs_id: f.fs_id, isdir: !!f.isdir, path: f.path })) };
  }, dir);

// /api/search 全盘搜索（只要 bdstoken，无需 sign；recursion=1 递归到所有子目录）
// ⚠️ 三条实测教训（都踩过）：
//   1) page/num 被服务端忽略：num=100 也一次返回全部命中（实测 474 条），page=2..20 把同一批原样再给一遍；
//      曾按「本页条数 < num 就停」写循环，结果放大 20 倍（474 → 9480）⇒ 必须按 path 去重 + 看 has_more。
//   2) 命中是**分词模糊**的，不是「路径/文件名含完整关键词」：关键词「四方井」的 444 个文件里，8 个只是
//      「四方村 / 走四方 / 四方坪」这类分词命中（路径与文件名都不含「四方井」）⇒ 调用方必须自己再收窄（见 findTargets）。
//   3) 走的是百度搜索索引，可能不含未索引文件 ⇒「搜到 0 条」不等于「网盘里没有」。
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
    return { errno: 0, list: out, pages };
  }, { kw, dir });

// 由关键词解析目标文件：/api/search 全盘召回 → 本地按文件名收窄（download / share 共用这一套解析）
const findTargets = async (page, kw, opts = {}) => {
  const s = await apiSearch(page, kw, '/');   // ⚠️ dir 只有 '/' 有效：给子目录会静默返回 0 条（见 references/pitfalls.md 4.7）
  if (s.errno !== 0) throw new Error('/api/search errno=' + s.errno + ' ' + (s.msg || ''));
  const files = s.list.filter((f) => !f.isdir);
  const hit = opts.pathMatch ? (f) => f.path.includes(kw) : (f) => f.name.includes(kw);
  return { recalled: s.list.length, matched: files.filter(hit), exact: files.filter((f) => f.name === kw) };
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
  return { h, ok: isJpeg || isPng || isZip || isPdf, isJpeg, isPng, isZip, isPdf };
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
  log(`  魔数 ${m.h} → JPEG=${m.isJpeg} PNG=${m.isPng} ZIP=${m.isZip} PDF=${m.isPdf}`);
  if (st.size !== meta.size || !m.ok) { log('!! 校验未通过（可能下到错误页或文件被截断）'); return { dest, ok: false }; }
  log('✔ 校验通过');
  return { dest, ok: true, size: st.size };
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
const shareFile = async (page, kw, period, pwdArg, opts = {}) => {
  const pwd = pwdArg || rndPwd();
  const picked = pickTarget(await findTargets(page, kw, { dir: opts.dir }), kw);
  if (!picked.ok) return { ok: false, reason: picked.reason || 'not-found' };
  const meta = picked.meta;
  const tok = await getToken(page);
  if (!tok) { log('!! 未取到 bdstoken'); return { ok: false, reason: 'no-token' }; }
  log(`分享 · ${meta.name} · fs_id=${meta.fs_id} · ${meta.path} · 有效期=${period}(${period === '0' ? '永久' : period + '天'}) · 提取码=${pwd}`);

  const res = await page.evaluate(async ({ fsid, period, pwd, tok }) => {
    const q = new URLSearchParams({ clienttype: '0', app_id: '250528', web: '1', channel: 'chunlei', bdstoken: tok }).toString();
    const body = new URLSearchParams({ fid_list: JSON.stringify([fsid]), period: String(period), pwd, channel: 'chunlei', schannel: '4' }).toString();
    const r = await fetch('/share/set?' + q, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return { status: r.status, raw: (await r.text()).slice(0, 900) };
  }, { fsid: meta.fs_id, period, pwd, tok });

  let j = null;
  try { j = JSON.parse(res.raw); } catch {}
  if (!j || j.errno !== 0 || !(j.link || j.shorturl)) {
    log(`!! 创建失败 HTTP ${res.status} ${j ? 'errno=' + j.errno + ' ' + (j.show_msg || '') : res.raw.slice(0, 200)}`);
    return { ok: false, reason: 'api-error', raw: res.raw };
  }
  const link = j.link || 'https://pan.baidu.com/s/' + j.shorturl;
  log(`✔ 已创建: ${link} · 提取码 ${j.pwd || pwd} · shareid=${j.shareid || ''}`);
  return { ok: true, link, pwd: j.pwd || pwd, name: meta.name, period, expiretime: j.expiretime };
};

// 单次匿名探针：用给定提取码访问分享链接，返回是否通过
const probeShare = async (link, code) => {
  const b = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  try {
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
  } finally { await b.close(); }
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

// ---------------- 主流程 ----------------
const run = async (cmd, a1, a2, a3) => {
  // 位置参数（关键词/目标目录/有效期…）要把 --xxx 选项及其取值排除掉
  const argv = process.argv.slice(3);
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' || a === '--ext') { i++; continue; }   // 这两个选项带取值（--dir 已废弃，仅吃掉它的取值以免混进位置参数）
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
    if (!a1) { log('用法: node pan.cjs search <关键词> [--ext=pdf,doc] [--path]'); await ctx.close(); process.exit(1); }
    const dir = '/';   // ⚠️ 实测 dir 只有 '/' 有效：给 /4-工作、/4-工作/、/4-工作/历年项目/ 一律返回 0 条
    if (a2 && a2 !== '/') log(`!! 忽略目录参数「${a2}」：/api/search 只支持 dir=/（给子目录会静默返回 0 条，别据此判断「网盘里没有」）`);
    const extEq = (process.argv.find((a) => a.startsWith('--ext=')) || '').slice(6);
    const extIdx = process.argv.indexOf('--ext');
    const extFlag = (extEq || (extIdx >= 0 ? process.argv[extIdx + 1] : '') || '').toLowerCase();
    const pathMode = process.argv.includes('--path');
    const res = await apiSearch(page, a1, dir);
    if (res.errno !== 0) { log(`!! /api/search errno=${res.errno} ${res.msg}`); await ctx.close(); process.exit(6); }
    const all = res.list.filter(pathMode ? (f) => f.path.includes(a1) : (f) => !f.isdir && f.name.includes(a1));
    // 坑：JS 字符串里的单反斜杠会被吃掉，正则实际变成 /.(pdf)$/（任意字符 + pdf），
    // 于是「abcpdf」这类没有扩展名的文件也会被算成 pdf。必须写双反斜杠才是字面量点号。
    const list = extFlag ? all.filter((f) => new RegExp('\\.(' + extFlag.split(',').join('|') + ')$', 'i').test(f.name)) : all;
    log(`关键词「${a1}」（目录 ${dir}）`);
    log(`  接口召回 ${res.list.length} 条 —— 分词模糊命中，含路径/内容相关，已按 path 去重（请求 ${res.pages} 页）`);
    log(`  → ${pathMode ? '路径' : '文件名'}含完整关键词 ${all.length} 条${extFlag ? `，其中 .${extFlag} 共 ${list.length} 条` : ''}`);
    const byExt = {};
    list.forEach((f) => { const e = (f.name.match(/\.([^.]+)$/) || [, '(无扩展名)'])[1].toLowerCase(); byExt[e] = (byExt[e] || 0) + 1; });
    if (!extFlag) log(`  扩展名分布 ${JSON.stringify(byExt)}`);
    list.forEach((f, i) => log(`  ${String(i + 1).padStart(3)}. ${(f.size / 1048576).toFixed(2)}MB  ${f.path}`));
    const outFile = path.join(ROOT, 'search-result.json');
    fs.writeFileSync(outFile, JSON.stringify({ keyword: a1, dir, ext: extFlag || null, at: new Date().toISOString(), recalled: res.list.length, matched: list.length, files: list, recalledFiles: res.list }, null, 2), 'utf8');
    log(`结果 -> ${outFile}（files = 文件名精确命中，含 fs_id；recalledFiles = 接口原始召回）`);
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
