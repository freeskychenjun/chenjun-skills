# single-html-report 代码评审（2026-12-28）

**评审对象**：`dev` 分支 `2e27082`，整个仓库 62 个文件　**关注点**：正确性、性能
**方法**：逐行通读全部源码 → 跑全量回归 → 对每个可疑点写小例子复现。文中标「已验证」的是实际跑出来的，标「推断」的是读代码得出、没有实机制造。

---

## 结论

**改完再合**。回归 182 项全过，三件套（规范 + 静态自检 + 浏览器验证）的骨架很扎实；但有 2 处会让「检查全绿」失真、或把合格产物判死，建议在同步到 `main` / 发布安装包之前改掉。改完只复查改动处即可，不用整体重审。

最要紧的 5 件事：

1. **规格模式裁掉没用的库之后，`check` 误报 `LIB_MISSING`**——「只有图表」或「只有地图」的规格文档，`ship_report` 退出码 1，发不出去（`scripts/check_single_html.py:184-187`、`scripts/gen_views.py:454-461`）。
2. **验证器漏报首屏之后的错误**——切到后面某个视图时才出现的 `console.error`、未捕获异常、CSP 违规、外链请求，verify 全部放过（`scripts/verify_single_html.py:429-433`）。
3. **`check` 把正文里括号内的网址当成「CSS 外链」判 ERROR**，会挡住正常交付（`scripts/check_single_html.py:150`）。
4. **规格模式 KPI 用 `format:"int"` 且值是字符串时不转义**，原样拼进页面（`templates/blocks.js:85`）。
5. **性能**：29 MB 产物上 `check` 要 4.4–4.7 s、`build` 1.2–1.5 s，其中约 3 s + 1 s 是重复的全文扫描；同一产物的 verify 热跑只要 2.6–3.1 s，`check` 反而成了最大头。

名词：CSP 是页面自带的「内容安全策略」，规定这个页面允许加载什么；Blob URL 是把内嵌的二进制变成一个临时网址交给 `<video>` / `<img>`；BOM 是文件开头 3 个字节的编码标记；DP 指 Douglas-Peucker 折线抽稀算法；traceback 指 Python 没被接住的异常打出的整屏报错。

---

## 看了什么、跑了什么

**看了**：`scripts/` 6 个脚本、`templates/skeleton.html` 与 `blocks.js`、`tests/` 下 9 个测试文件及夹具、`examples/spec` 全部、`examples/xiushui` 的业务代码与生成脚本、`SKILL.md`、`README.md`、两个 ps1、`reference/README.md`、`docs/design-notes.md`。`docs/` 下三份长文档只看了目录和「落地结果」一节；`vendor/` 两个库只查了是否含 `<!--`、`</script`；截图和音视频没看。

**跑了**：
- `SHT_REQUIRE_BROWSER=1 python -m unittest discover -s tests -v` → **182 项全过，168.7 s**，无跳过。
- 复现实验 20 多组（「已验证」的出处，关键几组的做法见文末附录）。

**没验证的**：
- 规格模式视频的 Blob 类型被写成 `image/webp`，Edge 靠内容嗅探能播；iOS WebKit、微信 XWeb 上没测。
- `_edge_pids` 误杀其它程序的 WebView 进程：只做了代码分析，没有实机制造并发。
- Python 低于 3.10 的行为：本机只有 3.14。

---

## 挡合并

### 1. 规格模式裁库后 `check` 误报：只有图表或只有地图的文档发不出去

**位置**：`scripts/check_single_html.py:182-187`（`LIB_MISSING` 判定）＋ `scripts/gen_views.py:454-461`（裁库）＋ `templates/blocks.js:186,195-199,225,378`（`echarts.init`、`L.tileLayer`、`L.map` 的字面量）

**为什么**：`gen_views.py` 按块类型把没用的库从模板里删掉（SKILL 1b 宣传的「视图按需求裁剪」），但 `blocks.js` 是整份内联的，里面字面上写着 `echarts.init(`、`L.map(`、`L.tileLayer(`。`check` 的判定是「业务脚本里出现 `echarts.` 且产物里没有 ECharts 指纹 → ERROR」，于是：

| 文档内容 | `ship_report` 结果 |
|---|---|
| 只有 notes / 只有表格（两个库都裁） | 通过 |
| **只有图表（裁了 Leaflet）** | **退出码 1**：`LIB_MISSING: 业务脚本用了 Leaflet 但产物未注入` |
| **只有地图（裁了 ECharts）** | **退出码 1**：`LIB_MISSING: 业务脚本用了 echarts 但产物未注入 ECharts` |
| 地图 + 图表都有（`examples/spec`） | 通过 |

现有测试 `test_map_only_spec_keeps_leaflet_and_drops_echarts` 只看模板文本，没跑 `check`，所以一直是绿的。

**怎么改**（任选其一，推荐 A）：
- A. 让 `check` 把 `BLOCKS` 运行时排除在「用了哪个库」的判定之外。`gen_views.apply_skeleton` 内联时给 `blocks.js` 加一对标记，`check` 只在 `LIB_MISSING` 这一条规则里先去掉这一段：

  ```python
  # gen_views.apply_skeleton：内联 blocks.js 时包一层标记
  lambda m: m.group(1) + "/* BLOCKS:RUNTIME:START */\n" + blocks_js.strip("\n")
             + "\n/* BLOCKS:RUNTIME:END */\n" + biz.strip("\n") + "\n" + m.group(2)

  # check_single_html：LIB_MISSING 规则用的 code 改成
  code = _strip_strings(re.sub(r"/\* BLOCKS:RUNTIME:START \*/.*?/\* BLOCKS:RUNTIME:END \*/", "", js, flags=re.S))
  ```
  语法基线、GCJ、`layerGroup` 几条规则继续扫 `blocks.js`（它是自家代码，该受约束）。
- B. `gen_views` 按需裁剪 `blocks.js`（没地图就不输出 `map` 和 `BASEMAPS`）。改动大、函数互相引用，不划算。

**验证**：已验证。`ship_report.py --spec ... --no-verify` 分别喂 5 种规格，退出码如上表。修法 A 做过原型验证：给 `blocks.js` 包上标记、`LIB_MISSING` 规则只看去掉这一段之后的代码，「只有图表」「只有地图」都不再误报；业务代码里直接写 `echarts.init(` 而没注入库的情况仍然能报（现有回归 `test_echarts_used_but_missing` 不受影响）。

### 2. 验证器漏报：首屏之后才发生的错误不进失败列表

**位置**：`scripts/verify_single_html.py:429-433`（只在 `_new_page` 返回后读一次 `errs` / `blocked`，之后不再读）

**为什么**：`errs`（pageerror、console.error、CSP 违规）和 `blocked`（被拦下的外链请求）两个列表在整轮验证里一直在追加，但只有页面刚加载完那一刻被读过一次。之后切视图、跑抽屉、打印时发生的错误，列表里有、报告里没有。实测：

- 在**第 3 个视图**的钩子里放 `console.error(...)`、`setTimeout(抛异常)`、`new Image().src = 'https://evil.example/...'` → 整轮 `verify` 的失败列表为 **空**。
- 同样三行放进首屏钩子 → 18 条失败（对照）。

说明边界：钩子里**同步**抛错仍然会被红卡（`data-hook-error`）抓到，所以最常见的失败不受影响；漏的是异步的——定时器、事件回调、懒创建的外链资源、CSP 拦截。另外桌面的深链检查只打开 `views[1]`，第 3 个及以后的视图没有「加载即触发」的二次机会。

**怎么改**：视图遍历、抽屉、打印、深链都跑完之后、拍最终截图之前，把新增的部分补进失败项：

```python
ctx, pg, errs, blocked = await _new_page(browser, url, kwargs)
n_err, n_blk = len(errs), len(blocked)
...
# _run_context 末尾（最终截图之前）
await _raf(pg, 2)                      # 给定时器/异步加载一个落地的机会
late_errs = errs[n_err:]
late_ext = [u for u in blocked[n_blk:] if not _host_allowed(u)]
fails += [f"{tag} 首屏之后 {e}" for e in late_errs]
if late_ext:
    fails.append(f"{tag} 首屏之后外部请求 {len(late_ext)} 个（零外链被破坏）: {late_ext[0][:80]}")
```

**验证**：已验证，做法见附录 A2。切视图之后回头读 `errs`，里面确实躺着 `console.error: late-console-error` 和一条 CSP 违规——数据一直在，只是没人回头读。建议同时补一条回归：把上面三行放进第 3 个视图的钩子，断言 `verify` 非空。

---

## 建议改

### 3. `check` 把正文里括号内的网址误判成「CSS 外链」

**位置**：`scripts/check_single_html.py:150-151`

**为什么**：正则是 `\(\s*['"]?https?://…`——少了 `url` 前缀，任何「左括号 + 网址」都中。报告正文里写一句「数据来源详见 (https://data.example.cn/wap)」就会被判 ERROR，退出码 1。这类引用在成果里很常见。

**怎么改**：只认 `url(`，并把扫描范围收到 `<style>` 块和 `style="…"` 属性里：

```python
for m in re.finditer(r"""url\(\s*['"]?https?://[^)"'\s]+""", no_script):
    issues.append(Issue("ERROR", "EXT_LINK", f"CSS 外链: {m.group(0)[:80]}"))
```

顺手把这一组外链正则都加 `re.I`（现在不认 `HTTP://`、`HTTPS://`，已验证放行）。

**验证**：已验证。在 `</main>` 前插入上面那句中文，`check` 返回 `EXT_LINK: CSS 外链`。

### 4. 规格模式 KPI：`format:"int"` 且值是字符串时不转义

**位置**：`templates/blocks.js:85`

**为什么**：`format === 'int'` 这一支在值不是数字时直接 `String(v)` 拼进 `innerHTML`，而旁边两支都走了 `esc()`。payload 里的站点名、备注只要带 `<`，轻则破版，重则执行脚本。SKILL 自己的规矩是「数据字段拼进 `innerHTML` 前一律 `esc()`」。

**怎么改**：

```js
if (it.format === 'int') text = isNum(v) ? Math.round(v).toLocaleString('zh-CN') : esc(v == null ? '—' : v);
```

**验证**：已验证。用 node 直接跑 `BLOCKS.render`，`{path:'n', format:'int'}` 且 `n = '12<img src=x onerror=alert(1)>'` → 输出原样的 `<img …>`；同一数据的另两个 KPI 是转义过的。

### 5. payload.json 带 BOM 时三个入口都是 traceback

**位置**：`scripts/build_single_html.py:231`、`scripts/gen_views.py:473`、`scripts/ship_report.py:206`（都用 `read_text("utf-8")`）；对照 `gen_views.py:470` 读 views.json 用的是 `utf-8-sig`

**为什么**：Windows 上「UTF-8 with BOM」很常见（Excel 另存、老版记事本），`json.loads` 见到 BOM 直接抛 `Unexpected UTF-8 BOM`。views.json 已经处理了，payload 没有——三个入口行为不一致。

**怎么改**：统一一个小工具函数，读 JSON 一律 `utf-8-sig`，并把 `JSONDecodeError` 包成一句人话（文件名 + 行列号）。`gen_views.py:470-472` 已有现成写法，照抄即可。

**验证**：已验证。给 `mini_payload.json` 加 BOM，`build_single_html` / `gen_views.generate` / `ship_report` 三个都抛 `JSONDecodeError`；同样带 BOM 的 views.json 走 `--spec` 被正常读入。

### 6. `ship_report.py` 不接住组装期的错误（它是 SKILL 推荐的唯一入口）

**位置**：`scripts/ship_report.py:206-229`

**为什么**：`build_single_html.main` 会把 `ValueError` 包成「组装失败：…」，`ship_report` 没有。实测以下情况都是整屏 traceback：
- payload 顶层自带 `meta` → `ValueError`（同一输入走 `build_single_html.py` 是一句中文提示）
- JSON 写坏 → `JSONDecodeError`
- `--media` 指向不存在的文件 → `FileNotFoundError`
- `--spec` 且没给 `--title` → `ValueError: 缺少标题`；第 226-228 行那句「组装失败：缺少 --title」**永远到不了**（`build()` 先抛了）

**怎么改**：把组装段包起来，和 `build_single_html` 对齐：

```python
try:
    if a.update:
        html, ver, date = B.update_payload(...)
    else:
        html = B.build(...)
        title, ver, date = a.title, a.version, a.date
except (ValueError, OSError, json.JSONDecodeError) as e:
    print(f"组装失败：{e}")
    return 1
```

`--use` 分支里 `_client` 也只接了 `OSError`，服务端回了一段坏 JSON 会漏成 traceback，同样补上 `ValueError`。

**验证**：已验证，上表 4 种情况都复现。

### 7. 规格模式：视图 id 叫 `resize` 会被外壳钩子覆盖，视图永远空白

**位置**：`scripts/gen_views.py:105-111`（id 校验）、`:417-429`（先写 `HOOKS.<id>`，有图表/地图时再写 `HOOKS.resize`）；`templates/skeleton.html:215,313`

**为什么**：`HOOKS` 是外壳和业务共用的命名空间，`resize` 是外壳保留名。文档里有图表或地图时，生成器先写 `HOOKS.resize = function(){ R(1,0) }`，紧接着又写 `HOOKS.resize = function(){ BLOCKS.resize(); }`，后者覆盖前者，这个视图再也不渲染。实测：视图里只有 kpi / notes 时，浏览器里打开是空白（kpi 0 个、文本长度 0），而 **verify 放行**（空容器没有静态断言；放表格块时会被「表格为空」抓到）。`validate()` 对 `resize` 没有任何提示。

**怎么改**：`validate()` 里加保留字；同时把外壳的钩子挪出业务命名空间，双保险：

```python
RESERVED_IDS = {"resize"}          # 外壳钩子名；constructor/toString 等会被赋值覆盖，不用管
if vid in RESERVED_IDS:
    errs.append(f"views[{vi}].id「{vid}」是外壳保留名（resize 钩子），换一个")
```

`skeleton.html` 里把 `HOOKS.resize` 改成 `HOOKS._resize`（业务侧的 `HOOKS.resize = …` 赋值和 `gen_views` 生成的同名行一起改；视图 id 不允许下划线开头，不会再撞），`activate()` 遍历时就不会碰到它。

**验证**：已验证，见附录 A5。

### 8. 规格模式 figure 的 Blob 类型固定是 `image/webp`

**位置**：`templates/blocks.js:280`（`b.mime || 'image/webp'`）、`scripts/gen_views.py:486-487`（`_media` 只用来选标签，没把 mime 写回块里）

**为什么**：`views.json` 的 `media[]` 里声明了 `mime`，生成器只用它决定生成 `<video>` 还是 `<img>`；到了运行时 `figure()` 读的是块自己的 `mime`，块里没写就落到 `image/webp`。实测：一个 MP4 的 figure，创建的 Blob 是 `image/webp / 145881 字节`。Edge 靠内容嗅探照样能播（`readyState 4`、`videoWidth 1280`），所以现在的回归抓不到；但声明类型是错的，WebKit / 老内核是否也嗅探没有把握（**推断**）。手写路线走 `MEDIA_SRC`，类型是对的。

**怎么改**：一行。`generate()` 遍历块时：

```python
if b["type"] == "figure":
    b["_media"] = list(media_decl.values())
    b.setdefault("mime", media_decl[b["media"]]["mime"])   # 声明的类型写回块，运行时 figure() 才用得上
```

顺手删掉 `business_js()` 的 `media_sel` 分支（`:406-409`）：`media_sel` 从来没被填过，测试也断言 `MEDIA_SRC = {}`，是死代码。

**验证**：已验证（Edge），做法见附录 A6。

### 9. 地图测站：一次点击触发两次打开抽屉，多压一条历史

**位置**：`templates/blocks.js:253`、`examples/xiushui/business.js:84`（可视圆点 `dot` 和透明热区 `hit` 各挂了一次 `click`，两个回调都是 `openDrawer`）

**为什么**：Leaflet 的 canvas 渲染器会把一次点击派发给命中位置上的**所有**图层，`dot` 和 `hit` 都在，所以回调跑两遍。实测手写示例和规格示例都是：点一次测站 → `history.pushState` 被调 **2 次**。后果是抽屉里「返回」按钮只回退一条，还剩一条多余历史，用户下次按返回键先「没反应」一次。

**怎么改**：只给热区 `hit` 挂回调（它比圆点大、完全盖住圆点），或者回调里先判重：

```js
var show = function () { if (drawerOpen() && last === p) return; last = p; openDrawer(popupHtml(p, b.label || 'name', P)); };
dot.on('click', show); hit.on('click', show);
```

**验证**：已验证，做法见附录 A7。`examples/xiushui/business.js:84` 同样写法，一并改。

### 10. `simplify_geojson.pop_fallbacks` 会动到用户属性

**位置**：`scripts/simplify_geojson.py:167-178`

**为什么**：`_fallback` 是 `do_geom` 写在几何对象上的内部标记，但 `pop_fallbacks` 遍历的是整个对象，`properties` 里也叫 `_fallback` 的用户字段会被当成交换数据：值是数字 → 被删掉并算进「回退环数」；值是字符串 → `TypeError: unsupported operand type(s) for +=: 'int' and 'str'`，CLI 直接崩。

**怎么改**：只在几何字典上认标记：

```python
if isinstance(o, dict) and "coordinates" in o and o.get("_fallback"):
    n += o["_fallback"]; o.pop("_fallback", None)
```

更干净的做法是让 `do_geom` 把回退数记到函数外的计数器里，不往对象上写标记。

**验证**：已验证，两种值都复现。

### 11. `build()` 的占位符多趟替换会改写数据

**位置**：`scripts/build_single_html.py:109-111`

**为什么**：9 个占位符逐个 `str.replace`，后替换的会改到先插入的内容。payload 里有 `{{DATE}}`、`{{TITLE}}`、`{{VERSION}}`、`{{AUTHOR}}`、`{{SIZE_INFO}}` 这样的文本，会被静默换成真值；带 `{{LEAFLET_JS}}` 则报「模板占位符未被替换」，把数据问题说成模板问题。实测 payload 的 `"版本 {{DATE}} 的 {{TITLE}} 汇总；编号 {{AUTHOR}}"` 出来变成 `"版本 2026-12-08 的 测试成果 汇总；编号 测试"`。

**怎么改**：对**模板本身**做一次单趟替换，插进去的内容不再被扫（顺带省掉 9 趟全文扫描）：

```python
def fill(m):
    k = m.group(0)
    return TOTAL_TEXT if k == "__TOTAL__" else parts[k[2:-2]]
html = re.sub(r"\{\{[A-Z_]+\}\}|__TOTAL__", fill, template)
```

`__TOTAL__` 的数值依赖最终长度，可以先填 0、替换完再对那一处做定点替换。

**验证**：已验证。

### 12. `_edge_pids` 用「启动前后进程差集」认定归属，可能误杀别的程序

**位置**：`scripts/verify_single_html.py:53-67,108-113,151-158`

**为什么**：Edge 冷启那 1–2 秒里，系统上任何新出现的 `msedge.exe` / `chrome.exe` / `msedgewebview2.exe` 都被记成「本次拉起的」，关闭会话时逐个 `kill()`。Windows 上小组件、Office、输入法随时会拉 `msedgewebview2.exe`，撞上就被杀。概率低，但后果是别的程序崩。另外注释说「先杀渲染进程再杀主进程」，PID 降序并不保证这个顺序。

**怎么改**：playwright 拉起的浏览器命令行里都带 `playwright` 标记（本机实测 6/6），按命令行认：

```python
if n in ("msedge.exe", "chrome.exe") and any("playwright" in a.lower() for a in p.cmdline()):
    out.add(p.info["pid"])
```

启动后扫一遍即可，不再做前后差集，也不再把 `msedgewebview2.exe` 算进来。

**验证**：推断（代码逻辑如此，没有实机制造并发）；「命令行带标记」这一点已验证。

### 13. `resize` 不节流，每个事件同步重排所有图表

**位置**：`templates/skeleton.html:313`、`templates/blocks.js:367-370`、`examples/xiushui/business.js:101`

**为什么**：手机浏览器地址栏收放、横竖屏切换时 `resize` 会连发，每发一次就同步跑 `invalidateSize` + 全部图表 `resize()`。桌面无头实测一次 4.1 ms（2 张图 + 1 地图，30 次 122 ms），手机上更贵。另外 `isMobile` 只在启动时算一次，跨 768px 的窗口变化不会重算图表布局参数。

**怎么改**：

```js
var rzT = 0;
window.addEventListener('resize', function () { clearTimeout(rzT); rzT = setTimeout(function () { if (HOOKS.resize) HOOKS.resize(); }, 100); });
```

**验证**：已验证耗时；节流后的效果未测。

### 14. 性能：大产物上 `build` / `check` 的重复全文扫描

**位置**：`scripts/check_single_html.py:124-134,145,184,255-262`；`scripts/build_single_html.py:129-144,166-183`

**实测**（本机，Python 3.14，同一份 29.2 MB 产物，内嵌约 21 MB 媒体）：

| 步骤 | 耗时 | 其中可以省掉的 |
|---|---|---|
| `build()` | 1.25–1.46 s | `size_report` 在 `build()` 末尾跑 1 次（全文跑 3 个正则 + 重读 3 个库文件，约 0.5 s），出报告时再跑 1 次；9 个占位符逐个 `replace` 加两次全文 `encode` 又占约一半；base64 编码本身只要 89 ms |
| `check()` | 4.4–4.73 s | `_business_scripts` 调 4 次各 0.42 s ≈ 1.7 s；`LIB_MISSING` 指纹比对时把 29 MB 全文去空白 ≈ 0.55 s；媒体体积用 `re.sub` 复制一份 ≈ 0.57 s；`SCRIPT_BLOCK.sub` 再复制一份 ≈ 0.40 s |
| `verify()`（热） | fast 2.6 s / full 3.1 s | 没有明显问题 |

对照 1.69 MB 的示例：`build` 61 ms、`check` 297 ms（`js_split` 词法 154 ms 是必要开销），都不用动。

也就是说在接近预算上限的产物上，一轮 `--use` 热跑里 `check` 比 `verify` 还慢，而项目在 verify 上已经下了很大功夫提速。

**怎么改**（都在现有函数内小改，不改行为）：
- `check`：`SCRIPT_BLOCK.finditer(html)` 只跑一次，`_business_scripts` 和媒体体积都从这一份结果派生；外链扫描直接在「脚本之间的文本片段」上逐段跑（取 `html[上一段末尾:m.start()]`），不再拼 `no_script` 大副本；媒体体积用「长度 − 空白字符数」代替复制；库有没有注入改用和 `build.LIB_MARKERS` 相同的横幅标记判断（`Licensed to the Apache Software Foundation` / `Leaflet 1.`），不必把全文去空白再比对指纹。
- `build`：体积构成直接从各部件算——媒体字节数 `media_block()` 已经返回、数据块长度和库大小也都是已知量，不必再对最终的 29 MB 全文跑 3 个正则（`size_report` 改成接收这些数，或只算一次并缓存）；`library_bytes` 的库文件读取加 `functools.lru_cache`；占位符改单趟（见第 11 条）。
- 预期：29 MB 产物 `check` 4.4 s → 约 1.5–2 s，`build` 1.3 s → 约 0.3 s；1.69 MB 产物 `check` 297 ms → 约 200 ms（都是估计值，剩下的主要是必要的一遍正则扫描）。

**验证**：耗时已验证（逐项单独计时）；改后收益是估计。

### 15. `simplify_geojson` 的 DP 在十万点级别偏慢

**位置**：`scripts/simplify_geojson.py:12-41`

**实测**：示例 `rivers.geojson` 1,917 点 15 ms，完全不用管；带噪声的合成折线 2 万点 1.0 s，10 万点 9.9–10.8 s。原因是每个点都要调一次 `_perp_dist` 再调 `math.hypot`。

**怎么改**：把距离计算内联、比平方距离、用 `bytearray` 当标记（见附录 A8 的原型），实测 **1.6×**，三档 tolerance 下保留索引与原实现**完全一致**。想要再多就得引入 numpy（按段向量化），属于可选依赖，看是否值得。

**验证**：已验证（对拍 + 计时）。

---

## 小问题

- **`--date` 不校验也不转义**（`build_single_html.py:103,228`）：`--date 2026/12/28` 会让文件名带斜杠，报 `FileNotFoundError`；`--date 'x<b onclick=…>'` 原样进 HTML。建议校验 `^\d{4}-\d{2}-\d{2}$` 并 `html_mod.escape`。已验证。
- **`js_sanitize` 只转小写**（`build_single_html.py:29-31`）：浏览器的 `</script` 结束标签不分大小写，`</SCRIPT>` 不会被转义。当前两个 vendor 库里都没有这种写法（已验证），改成 `re.sub(r"</script", r"<\\/script", s, flags=re.I)` 即可。
- **gen_views 的 `</script` / `<!--` 检查只扫块内字段、且大小写敏感**（`gen_views.py:277-280,506-508`）：`view.label`、顶层 `title` 不在块里，混写的 `</ScRiPt>` 能一路进产物（已验证 `validate` 放行、`generate` 成功）。下游 verify 会因页面崩掉拦下来，但报错指向不明。改成 `_strings(spec)` 全量扫 + `.lower()`。
- **notes 白名单的事件属性正则能绕过**（`gen_views.py:244`）：`<p/onclick="…">`、`<p title="a>b" onclick=x>` 都放行（已验证）。它是防 agent 顺手写脚本的护栏，被意外绕过的概率很低，但既然做了就做实：用 `html.parser.HTMLParser` 解析标签，属性名以 `on` 开头或等于 `style` 就拒。
- **calc 的 `inputs[].path` 不要求标量**（`gen_views.py:264`）：指向对象或含分号的字符串时，`data-values` 生成乱码（已验证）。照 kpi 的做法校验一下即可。
- **同日对同一旧文件两次 `--update`，第二次静默覆盖第一次的产物**（`build_single_html.py:160-163`）：版本号、日期相同就是同一个文件名。已验证。建议目标已存在时打印一句「已覆盖」。
- **`ship_report.py` 不透传体积上限**（`ship_report.py:235` 写死 `C.check(html, 30, 15)`）：SKILL 和 README 都说可以用 `--max-*-mb` 单独覆盖，但推荐的唯一入口没有这些参数，超限只能退回三步流程。
- **`check` 的内联库识别靠体积启发式**（`check_single_html.py:131`）：脚本超过 100 KB 且前 5000 字符提到 Leaflet/ECharts 就整段跳过所有业务规则。手写业务脚本超过 100 KB 且开头有相关注释时，会连语法基线一起漏检。建议改成按 `LIB_MARKERS` 精确认库。
- **死代码与残留**：`check_single_html.BUSINESS`、`verify_single_html.CHECK_CANVAS` / `_launch` 没有任何引用；`tests/test_check.py:140` 多出一行引用未定义 `PAY` 的 `return`（被下一行盖住，从未执行）；`tests/test_gen_views.py:4` 的说明提到不存在的 `tests/test_spec_e2e.py`。
- **`--serve` 先起浏览器再绑端口**（`ship_report.py:95-99`）：端口被占时先白等一次冷启才报错，浏览器靠 `atexit` 才收掉。先 `bind` 再 `get_session()`。
- **README 写「Python 3.8+」，但 `Path.write_text(..., newline="\n")` 是 3.10 才有的参数**（`build_single_html.py:162`、`gen_views.py:516`、`examples/xiushui/make_template.py:27`）。推断（按 Python 官方文档，本机没有旧版可测）。要么 README 改 3.10+，要么换 `open(..., newline="\n")`。
- **`sync_public.ps1 -WhatIf` 并非「什么都不碰」**：先 `checkout public` 再 `read-tree -u --reset dev`，工作区和暂存区都被改了，靠 `finally` 切回来；中途被打断会停在 `public` 上带着 dev 的内容。`-WhatIf` 改成 `git diff --stat public dev` 就真的只读。

---

## 想问问

> 处理结果（2026-12-28）：Chenjun 拍板四条都按评审建议落地，决定与理由记在 `docs/design-notes.md`「2026-12-28 评审后的四个决定」。

1. **`--bump minor` 实际是主版本 +1（0.1 → 1.0），`--bump patch` 是次版本 +1**，名字和通常语义相反。SKILL 里就是这么写的，是有意的吗？如果是「主.次」两段式，叫 `--bump major` / `--bump minor` 会少踩坑。
2. **KPI 不写 `digits` 默认 0 位小数，表格默认 1 位**（`blocks.js:86` vs `:28`）：面积 1234.5 在 KPI 里显示 1235，表格里是 1234.5。是有意让 KPI 更「整」吗？
3. **`check` 把骨架约定当成所有产物的硬性 ERROR**（`<main hidden>`、`#fallback`、`header.hd` 等）：是打算只支持骨架产物，还是以后要放开？如果只支持骨架，报错里说明一句「check 只适用于骨架产物」会省很多排查。
4. **规格模式的 `MEDIA_SRC` 机制是否打算启用？** `media_sel` 参数目前恒为空、`business_js` 里那一支是死代码，测试也把它锁成空。如果确定不用，可以删掉；如果要用，第 8 条的 MIME 问题就得换个解法。

---

## 做得好的

- **验证器的并发模型很干净**：7 个上下文 + 无脚本一起跑、事件驱动等待、CDP 截图、进程级共享会话，实测 29 MB 产物完整验证只要 3.1 s；`_run_context` 的 `try / except / finally` 让单个上下文挂掉不影响其余，红卡、空表、零画布、外链、打印、深链、拼图新鲜度各有回归。
- **坑位防护是实打实的**：payload 的 `<` 统一转 `\u003c`；`calcExpr` 手写递归下降解析器，不依赖 `eval`，和 CSP 兼容；`toGCJ / wgs2gcj` 固定转一次，`check` 对没转的几何入口报 WARN；`SHT_REQUIRE_BROWSER=1` 杜绝浏览器测试静默跳过。
- **文档把「为什么」写清楚了**：`docs/design-notes.md` 每条规则都有由来和实测依据，这次评审能很快判断哪些是有意为之、哪些是漏网。

---

## 建议落地顺序

1. 第 1、2 条（挡合并）——各约 10 行改动，各补一条回归。
2. 第 3、4、5、6 条——都是一两行，但直接影响日常交付：误报、注入、BOM、traceback。
3. 第 14 条（性能）——`check` / `build` 去重复扫描，大产物上每轮省 3–4 秒。
4. 第 7、8、9、10、11、12、13 条和「小问题」——顺手改。
5. 「想问问」四条定下来之后，把结论补进 `docs/design-notes.md`。

---

## 附录：复现方法

实验脚本放在仓库外的临时目录里跑，不改仓库任何文件。下面是关键几组的最小做法，`ROOT` 指仓库根目录，先 `sys.path.insert(0, str(ROOT / "scripts"))`。

**A1 裁库误报（第 1 条）**
用 `ship_report.main(["--spec", views, "--payload", payload, "--title", "T", "--out", out, "--no-verify"])` 跑一份只有一个 chart 块的 views.json（记得写 `footer`），退出码 1，输出里有 `LIB_MISSING: 业务脚本用了 Leaflet`。把 chart 换成 map，得到 echarts 版的同一句。

**A2 验证器漏报（第 2 条）**
取骨架，`VIEWS` 改成三个视图，在 `/* BUSINESS:END */` 前加：

```js
HOOKS.two = function () {
  console.error('late-console-error'); setTimeout(function () { throw new Error('late boom'); }, 0);
  var im = new Image(); im.src = 'https://evil.example/late.png'; document.getElementById('view-two').appendChild(im);
};
```

`VIEWS:END` 前加对应的两个 `<section class="view">`，`B.build` 后 `V.verify(path, shots)` → `[]`。把 `HOOKS.two` 换成 `HOOKS.overview = function () { … }` 的形式 → 18 条失败。

**A3 KPI 不转义（第 4 条）**
node 里先定义 `esc` 和一个只记录 `innerHTML` 的假 `el`，把 `templates/blocks.js` 整个读进来，再 `BLOCKS.render({type:'kpi', items:[{label:'A', path:'n', format:'int'}]}, el, {n:'12<img src=x onerror=alert(1)>'}, {})`。

**A4 BOM（第 5 条）**
`path.write_bytes(b"\xef\xbb\xbf" + 原文件)`，分别喂三个入口。

**A5 `resize` 视图（第 7 条）**
views.json 两个视图：`a` 放 chart，`resize` 放 kpi + notes。`G.generate` → `B.build` → `V.verify` 返回 `[]`；浏览器里 `__report.showView('resize')` 后 `#view-resize` 里 `.kpi` 数为 0。

**A6 Blob 类型（第 8 条）**
`ctx.add_init_script` 包一层 `URL.createObjectURL` 记录 `blob.type`，figure 块不写 `mime` → 记到 `image/webp`；块里写 `"mime": "video/mp4"` → `video/mp4`。

**A7 双击抽屉（第 9 条）**
init 脚本里给 `window.L` 设 setter，包一层 `L.Evented.prototype.on` 把挂了 `click` 的图层记下来；进入地图视图后取半径最大那个图层的 `latLngToContainerPoint`，`page.mouse.click` 那个点。包一层 `history.pushState` 计数，点击后计数为 2。

**A8 DP 提速原型（第 15 条）**

```python
def fast_indices(coords, tolerance):
    n = len(coords)
    if n <= 2 or tolerance <= 0:
        return list(range(n))
    keep = bytearray(n); keep[0] = keep[-1] = 1
    tol2 = tolerance * tolerance
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        x1, y1 = coords[i][0], coords[i][1]; x2, y2 = coords[j][0], coords[j][1]
        dx, dy = x2 - x1, y2 - y1; dd = dx * dx + dy * dy
        best, bidx = tol2, -1
        for k in range(i + 1, j):
            x, y = coords[k][0], coords[k][1]
            t = (((x - x1) * dx + (y - y1) * dy) / dd) if dd else 0.0
            t = 0.0 if t < 0 else 1.0 if t > 1 else t
            ex, ey = x - (x1 + t * dx), y - (y1 + t * dy)
            d2 = ex * ex + ey * ey
            if d2 > best:
                best, bidx = d2, k
        if bidx >= 0:
            keep[bidx] = 1; stack.append((i, bidx)); stack.append((bidx, j))
    return [k for k in range(n) if keep[k]]
```

**A9 耗时（第 14、15 条）**
用 `examples/xiushui/template.html` 加一个约 21 MB 的假 `--media` 构建 29.2 MB 产物，对 `C.check`、`B.build` 各跑一次 `cProfile`，再对 `_business_scripts`、`SCRIPT_BLOCK.sub`、`re.sub(r"\s+", "", html)`、`B.size_report` 单独计时；DP 用 `random.random() * 0.0004` 加噪的合成折线。
