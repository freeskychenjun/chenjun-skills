# PPT JSON 速查卡（照抄就能跑）

> **为什么有这份文件**：v1.40 的 6 次「简单任务」试点审计（3 类任务 ×2 次，全新子代理，同一份 8 页中文汇报稿）实测 **23/40/41/42/52/58 步（中位 41.5）、墙钟 4.0–13.0 min（中位 10.6）**，而目标本来是 4–8 步；墙钟的 **53–87%（中位 74%）在步与步之间等模型**，所以唯一有效的杠杆是压步数。真正改稿只要 **1–3 条命令**，其余全是「找参数 + 自证 + 收拾现场」——**最大空转就是不信文档、去 grep helper 的 C# 源码找参数**（单次 0–14 步，中位 9），根因是 `batch` 的 ops JSON、`text -Items`、`format` 的字段只有零散示例、没有「照抄就能跑」的完整 schema。本文档就是那份 schema。
>
> **用法三步**：① 把下面任意 JSON 存成文件；② 写操作用 `woc.ps1 ppt batch -Ops <文件> -StopOnError`（列表类用 `-Items <文件>`）；③ 看 stdout 的 `{"ok":...}` 与 `failedCount`/`skippedCount`/逐项 `ops[].ok`。**文件一律 UTF-8**（wrapper 按 UTF-8 读），**路径一律写绝对路径**（batch 只对 `doc` 做相对路径解析，`path` 交给 helper，helper 的工作目录不是你的工作目录）。
>
> **状态标记**：「**v1.40 实测通过**」= 参数名已逐行对照 `scripts/ppt.ps1` 与 `scripts/helper/ppt/*.cs`，且该组合在本轮审计中真机跑通；「**按代码参数整理**」= 参数名与代码一致，但本轮没有真机复跑这个片段。

---

## 0. 最小可跑：一次 `batch` 摆「一张图 + 一条说明文字」

**用途**：给第 3 页摆半页照片 + 图注，两条命令合成一次进程启动。

`ops.json`（完整、可直接存盘）：

```json
{"ops":[
  {"cmd":"image","doc":"D:\\稿\\汇报.pptx","slide":3,"path":"D:\\稿\\图\\现场.jpg","l":0,"t":0,"w":480,"h":540},
  {"cmd":"textbox","doc":"D:\\稿\\汇报.pptx","slide":3,"text":"左岸生态护坡（2026 年 4 月）","l":504,"t":404,"w":420,"h":96,"size":14,"color":"#333333","name":"cap-photo"}
]}
```

命令行：

```
powershell -Mta -NoProfile -ExecutionPolicy Bypass -File <skill>\scripts\woc.ps1 ppt batch -Ops ops.json -StopOnError
```

返回（节选）：

```json
{"ok":true,"cmd":"batch","result":{"count":2,"okCount":2,"failedCount":0,"totalMs":97,
 "ops":[{"i":1,"ms":35,"ok":true,"result":{"added":"图片 3","slide":3,"size":{"w":480.0,"h":540.0}}},
        {"i":2,"ms":62,"ok":true,"result":{"added":"cap-photo","slide":3,"textAfter":"左岸生态护坡（2026 年 4 月）", "...":"..."}}]}}
```

**怎么判成功**：普通（非严格）批次的 `ok:true` 只代表至少一条 op 成功；技能内写批次必须带 `-StopOnError`，首个失败后保留已成功项、余项标记 `skipped`，顶层 `ok:false`、退出码 2，并返回 `skippedCount`。无论哪种模式都要看 `failedCount==0`、`skippedCount==0` 并逐条核对 `ops[].ok`；不要把 `save`/`close`/`quit` 放进编辑批次。

> 状态：**v1.40 实测通过**（审计里 `batch` 5 条 op 891 ms，单条 35–204 ms）。

---

## 1. `batch` 的外层结构与三条硬规矩

```json
{"ops":[
  {"cmd":"<命令>","doc":"D:\\稿\\汇报.pptx", "...":"该命令自己的参数"},
  {"cmd":"<命令>","doc":"D:\\稿\\汇报.pptx", "...":"..."}
]}
```

- **每个 op 就是一条完整 helper 请求**，必须自己带 `cmd`（`read`/`slide`/`text`/`textbox`/`image`/`shape`/`format`/`save`…）和 `doc`；它**不经过** `ppt.ps1` 的参数映射（所以键名是 helper 的键名，例如 `slide`、`path`、`l/t/w/h`，不是 `-Slide` 这种命令行写法）。
- **`batch` 能跑任意普通命令**（`open`/`read`/`check`/`render`/`snapshot`/`text`/`format`/`slide`/`image`/`shape`…）：实测 4 条 op 全 `ok`，每条各有自己的 `ms/ok/result`（17.2 s 里 `open` 冷启动占 12.1 s）。**`serve` 与嵌套 `batch` 不要放进去**。
- **op 之间不共享状态、失败不回滚其它 op**：每条独立返回自己的 `ok`。通用 `batch` 不保证整批回滚；技能内写批次加 `-StopOnError` 后首个失败即停止后续写入，保留已成功项、余项 `skipped`（新增 `skippedCount`，顶层 `ok:false`、退出码 2）。写入失败/超时/断连后不要盲目重发；结果可能已送达（含 `outcome:"unknown"`）先回读/`diff` 核实。要「要么全成」仍应一条命令一条 op 或使用命令自身的原子批。
- **路径绝对化**：`doc` 由 wrapper 转绝对路径；`path`/`textFile`/`as` 等**必须自己写绝对路径**。
- `doc` 必须是**已经用 `open` 打开的那份**的全路径；普通 `open` 对不存在的路径返回 `NOT_FOUND`，只有显式 `open -Create` 才新建并保存（见 `how:"created"`）。

> 状态：**v1.40 实测通过**（`{"ops":[...]}` 结构、`okCount/failedCount` 信封）。

---

## 2. `image`：插图 / 换照片

**用途**：把照片按指定矩形摆进去。源图宽高比与目标框不一致时用 v1.42 的 `-Fit`（见下），不必自己预裁。

```json
{"cmd":"image","doc":"D:\\稿\\汇报.pptx","slide":3,"path":"D:\\稿\\图\\右岸.jpg","l":480,"t":0,"w":480,"h":540}
```

键盘命令（单条，不用 JSON 文件）：

```
woc.ps1 ppt image -Doc "D:\稿\汇报.pptx" -Slide 3 -Path "D:\稿\图\右岸.jpg" -L 480 -T 0 -W 480 -H 540
```

返回：

```json
{"ok":true,"result":{"added":"图片 3","slide":3,"size":{"w":480.0,"h":540.0}}}
```

### `-Fit cover|contain`（v1.42）

源图宽高比与目标框不一致时用它。`-Fit` 必须配 `-W` / `-H`——至少给一个，缺的那一边按源图比例补；一个都不给报 `BAD_ARGS`（`image -Fit needs -W and/or -H to know the target box`）。

- `cover`：先按目标框（`w/h`）的宽高比把源图**居中裁好再插入**——满幅、不拉伸。1728×985 的照片进 480×540 不再被压扁，代价是左右（或上下）各裁掉一点；
- `contain`：整张图**等比缩进**框内并居中，什么都不裁；返回的 `size` 是缩放后的实际尺寸（会比你要的 `w/h` 略小）。

```json
{"cmd":"image","doc":"D:\\稿\\汇报.pptx","slide":3,"path":"D:\\稿\\图\\右岸.jpg","l":480,"t":0,"w":480,"h":540,"fit":"cover"}
```

返回多一个 `fit`（只在给了 `-Fit` 时出现）：

```json
{"ok":true,"result":{"added":"图片 3","slide":3,"size":{"w":480.0,"h":540.0},"fit":"cover"}}
```

`-Fit` 传其它值同样报 `BAD_ARGS`（`image -Fit must be cover or contain (got "crop")`）。

**怎么判成功**：`result.size.w/h` 与你要的 `w/h` 一致（`contain` 时看它是不是等比缩放后的尺寸）；图宽 <20% 页宽时另给 `note`。**不传 `l/t` 又给了 `w/h` 时图会居中**。

> 状态：**v1.42 实测通过**（新增 `-Fit cover|contain`；中文路径内部转 ASCII 临时副本再 `AddPicture`）。

---

## 3. `textbox`：自由文本 / 图注 / 色块上的字

**用途**：新建一个文本框（不给 `-Font` 时继承本稿主题字体，不是宋体）。

```json
{"cmd":"textbox","doc":"D:\\稿\\汇报.pptx","slide":3,"text":"左岸生态护坡（2026 年 4 月）","l":504,"t":404,"w":420,"h":96,
 "font":"微软雅黑","size":14,"color":"#333333","margin":0,"name":"cap-photo"}
```

字段：`slide`（必）、`text` 或 `textFile`（二选一）、`l/t/w/h`、`name`、`margin`（不传=0；`-1` 语义=保留 WPS 默认）、`font`/`size`/`bold`/`italic`/`color`/`align`。
换行写 `\\n`（JSON 里两个反斜杠 + n）；**v1.41 起每一行是真的段落**（原来会被 WPS 压成一行空格）。
**v1.41 起 `l/t/w/h` 就是最终几何**：helper 会关掉 WPS 的"按文字缩放文本框"并回写这四个值，命令返回后 `read` 到的 `h` 等于你请求的 `h`（原来会被压成文字高度，例如 `-H 48` 回读 31.5）。
⚠️ **返回里的 `textAfter` 是单行摘要**（换行显示成空格）——要证明"确实写了 3 段"请看 `read` 回读的 `text`（`text` 里换行是 `\n`），不要用 `textAfter` 判多行。

返回：

```json
{"ok":true,"result":{"added":"cap-photo","slide":3,"textAfter":"左岸生态护坡（2026 年 4 月）",
 "font":{"name":"微软雅黑","nameFarEast":"微软雅黑","size":14.0,"inherited":false},
 "margins":{"l":0.0,"t":0.0,"r":0.0,"b":0.0},"fits":true,"needHeight":18.6,"boxHeight":96.0}}
```

**怎么判成功**：`fits:true`；`fits:false` 时看 `needHeight` vs `boxHeight`（note 会直接说"需要约 Npt / 框只有 Mpt"）。`font.inherited:true` = 没给字体、已继承主题字体。

> 状态：**v1.40 实测通过**（`textbox` 默认继承主题字体、`fits`/`needHeight` 预判）。

---

## 4. `shape -Action add`：色块 / 圆角块 / 椭圆 / 分隔线

**用途**：画矩形色条、圆角卡片、圆点；**分隔线 = 高度 2–4 pt 的矩形**。

```json
{"cmd":"shape","doc":"D:\\稿\\汇报.pptx","slide":3,"action":"add","type":"rect",
 "l":80,"t":200,"w":800,"h":3,"fill":"#EDA103","name":"divider-1"}
```

`type` 只有 `rect` / `roundrect` / `ellipse`（也认中文 `矩形`/`圆角矩形`/`椭圆`/`oval`）。
可选键：`l/t/w/h`（缺省按 960×540 版面给比例）、`fill`（纯色，`#RRGGBB`）、`line`（**边框**色，不是形状类型）、`text`（形状内文字）、`name`。
**没有 `-Type line`**：写 `line`/`直线` 会直接 `BAD_ARGS` 并提示用 rect + 小 H。

返回：

```json
{"ok":true,"result":{"added":"divider-1","slide":3,"type":"rect"}}
```

**怎么判成功**：`added` 是形状名；**填充是否真生效用同页一次 `read` 看这个形状的 `fill`**（见第 10 节）。

> 状态：**v1.40 实测通过**（`-Fill` 顺序 BUG 在本版修好：先 `Fill.Solid()` 再设 `ForeColor`，不再被重置成白色）。
> `roundrect` / `ellipse` 与 `line`（边框色）字段：**按代码参数整理**。

---

## 5. `text -Items`：一次改一堆文字（锚点校验）

**用途**：按「页号 + 形状名 + 期望前缀」批量改写文字；`expect` 不匹配**整批拒绝**，不会改错形状。

`text-items.json`：

```json
{"items":[
  {"slide":3,"shape":"cap-photo","expect":"左岸","text":"左岸生态护坡（2026 年 4 月，格宾网）"},
  {"slide":4,"shape":"Title 1","expect":"投资","text":"投资估算与资金筹措"}
]}
```

命令行：

```
woc.ps1 ppt text -Doc "D:\稿\汇报.pptx" -Items text-items.json
```

返回：

```json
{"ok":true,"result":{"applied":[
 {"slide":3,"shape":"cap-photo","before":"左岸生态护坡（2026 年 4 月）","textAfter":"左岸生态护坡（2026 年 4 月，格宾网）"}],
 "count":1,"note":"compare every textAfter against what you intended - that is the cheapest way to catch a wrong-shape write"}}
```

字段：每项 `slide`（必，1 基）、`shape`（`read` 给的名字）或 `shapeIdx`（1 基序号）、`expect`（**前缀**，不是全文）、`text` 或 `textFile`。
不写 `shape` 时：先找标题占位符，再找第一个有文字的形状。

**怎么判成功**：`ok:true` + 逐条比对 `applied[].textAfter`。`ANCHOR_MISSING` = 前缀不符（`nothing was changed`）。**一条 `text -Items` 干的活别拆成 N 条 `text`**。
**整批是全有或全无**：任一条失败，其余条目一个字都不会被改；v1.41 起错误消息会点名第几条、哪一页，例如
`item 2 of 2 (slide 5): no shape named "NoSuchShape 9" on that slide; read the slide to see shape names - no item was changed`
—— 按这句话去看那一页的 `read`（不要以为是命令本身坏了）。`\\n` 写多行同样是真的分段，形状几何不会被文字压扁。
⚠️ **别用 `textAfter` 证明多行**：它只是单行摘要（换行显示成空格）；判"确实写成了 2 段"请看 `read` 回读的 `text`。

**v1.42 起写文字不会重置字体**：`text -Items`（以及单条 `text`）只换文字内容——形状原有的**字体、字号、加粗、字色全部保留**。旧版会被 WPS 重置成宋体，改完还得补一条 `format` 才对齐；现在一条命令收工，改完用 `read` 的 `font`/`textColor`/`bold` 复核（见 §10）。

⚠️ **保留的是"形状级"快照**（`Font.Name` / `NameFarEast` / `Size` / `Bold` / `Color`）。两种情况下中文仍会"看起来没保住"：① 原 run 只有 `<a:latin>` 没有 `<a:ea>`（python-pptx 等工具造的稿很常见）——WPS 对中文按回落规则渲染，`read` 会看到 `fontLatin` 有值而 `fontFarEast` 缺失；② 同一段里混排了多种字体——只能还原形状级的合并值。**要保证中文字形，动手后补一条 `format -Font 宋体`（或 `font -Font 宋体` 整稿）再 `read` 复核 `fontFarEast`。**

> 状态：**v1.42 实测通过**（写文字保留原字体；pass1 全校验 → pass2 才写，失败按序回滚）。

---

## 6. `format`：字号 / 颜色 / 粗体 / 对齐 / 字体 / 填充

**用途**：只改**文字形状**的格式（新框先用 `textbox` 建）。批量就用 `batch` 里放多条 `format` op。

```json
{"cmd":"format","doc":"D:\\稿\\汇报.pptx","slide":3,"shape":"cap-photo",
 "font":"微软雅黑","size":12,"bold":true,"italic":false,"color":"#FFFFFF","align":"center","fill":"#053B58"}
```

字段：`slide`、`shape` 或 `shapeIdx`、`font`、`size`、`bold`、`italic`、`color`、`align`、`fill`。
`align` 取值：`left` / `center` / `right` / `justify`（也认中文 `居中`/`居右`/`两端对齐`）。
`bold`/`italic` 传 JSON `true/false`（不是 `-1`）。

返回：

```json
{"ok":true,"result":{"slide":3,"shape":"cap-photo","readBack":{"font":"微软雅黑","fontFarEast":"微软雅黑","size":12.0,"bold":-1,"h":96.0}}}
```

**怎么判成功**：`readBack` 与请求一致（WPS 的 `bold` 回读是 `-1`/`0`；`font` 是西文字体、`fontFarEast` 是中文字体，中文字形看后者）。
**v1.41 起改字体不会改变形状高度**：原来 WPS 会在设字体后把 frame 收缩成文字高度（330 → 85.6），现在 helper 关掉自动缩放并在写完回写几何；`readBack.h` 就是改完的高度，可直接比对。
形状没有文字会直接 `BAD_ARGS`。
整套换字体用 `font -Font <字体名>`（全稿扫一遍，含组合/表格单元格），不要拿 `format` 逐形状刷。

> 状态：**v1.40 实测通过**（`format` 的 `fill` 与 `shape add` 用同一处顺序修复）。`align` 中文别名**按代码参数整理**。

---

## 7. `slide -Action add -Preset split|gallery`：成品版式建页

**用途**：一条命令出「半页满版图 + 半页文字」（`split`）或「多图网格 + 题注」（`gallery`），比手搓 image+shape+textbox 省 5 步。

`split.json`（整份文件就是一个版式对象，不用套 `items`）：

```json
{"title":"右岸护坡","text":["2026 年 4 月完成 1.2 km","坡度 1:2.5，格宾网护坡"],"image":"D:\\稿\\图\\右岸.jpg","side":"right"}
```

**硬提示：`text` 里的 `\n` 会被压成空格**（`"line one\nline two"` 渲染成 `line one line two`）。要真多行就用 `points:["…","…"]` 数组，或建完页后用一次 `text -Items` 重写该形状。

命令行：

```
woc.ps1 ppt slide -Doc "D:\稿\汇报.pptx" -Action add -Preset split -Items split.json
```

`gallery.json`：

```json
{"title":"现场照片","fit":"cover","images":[
  {"path":"D:\\稿\\图\\a.jpg","caption":"上游围堰","fit":"cover"},
  {"path":"D:\\稿\\图\\b.jpg","caption":"下游护坡","fit":"cover"}
]}
```

命令行：`woc.ps1 ppt slide -Doc "D:\稿\汇报.pptx" -Action add -Preset gallery -Items gallery.json`

返回：

```json
{"ok":true,"result":{"added":9,"slides":9,"preset":{"preset":"split","slide":9,
 "shapes":[{"name":"Title 1","type":"17","l":48.0,"t":40.0,"w":500.0,"h":60.0,"text":"右岸护坡"}],
 "overflowWarnings":[]}}}
```

**怎么判成功**：`preset.overflowWarnings` 为空（有内容 = 有形状出页，必须处理）；`fontSizeDrops` 非空 = 字被自动缩过，要复核。`split` 必须有 `title`。

> 状态：**v1.40 实测通过**（`split -Items` 的单个版式对象已验证：返回 `added`，生成 `splitImage` 480×270 右侧 + 标题 + 金色小条 + `body`；但 `text` 里的 `\n` 会被压成空格，见上方硬提示。`gallery` 的 `fit` 只认 `contain`/`cover`；字段契约与全 8 档版式见 [ppt-presets.md](ppt-presets.md)）。`gallery` 的 `aspect` 字段**按代码参数整理**。

---

## 8. `slide -Action dup`：复制一页当「与现有版式一致的新页」

**用途**：要加一页**和老页长得一样**的内容页时最快的一条路——复制最接近的那页，再用一次 `text -Items` 改字（实测 1–2 条命令）。

```
woc.ps1 ppt slide -Doc "D:\稿\汇报.pptx" -Action dup -Index 5 -At 6
```

返回：

```json
{"ok":true,"result":{"duplicated":5,"added":6,"slides":9}}
```

**怎么判成功**：`added` = 新页页号（`-At` 指定或默认追加到末尾）。`dup` 走剪贴板但会自动还原用户剪贴板（不用自己备份）。

> 状态：**v1.40 实测通过**（内部 `ClipboardKeeper` 保护）。

---

## 9. `save` / `finish` / `close`：落盘与收工

```
woc.ps1 ppt save -Doc "D:\稿\汇报.pptx"                          # 存回原文件（仅用户要求/确认后）
woc.ps1 ppt save -Doc "D:\稿\汇报.pptx" -As "D:\稿\汇报-v2.pptx"  # 另存（.pdf 走 SaveAs 32）
woc.ps1 ppt finish -Doc "D:\稿\汇报.pptx"                        # 默认收尾：保持打开、清提示、不保存不关闭
woc.ps1 ppt close -Doc "D:\稿\汇报.pptx" -Save                    # 用户明确要保存并关闭时才用
woc.ps1 ppt close -Doc "D:\稿\汇报.pptx" -Discard                 # 用户明确丢弃未保存改动并关闭时才用
```

返回：`{"saved":"D:\\稿\\汇报.pptx"}` / `{"savedAs":"D:\\稿\\汇报-v2.pptx"}` / `{"exported":"…pdf"}`
`close -Save` → `{"closed":"…","saved":true,"presentationsLeft":0,"processes":{"wpp":0}}`（`presentationsLeft==0` 时自动 Quit）。

**怎么判成功**：`save.saved` 等于原路径、`savedAs/exported` 等于目标路径；`close.saved:false` 表示本来就没脏、没有真写盘（不是失败）。
**收尾规则**：默认 `finish -Doc <路径>` 保持文稿打开，不保存、不关闭；只有用户明确要求关闭才 `close -Doc <路径>`。存在未保存改动且去留未明确时保留窗口并说明待决定项；未保存关闭只能用明确 `-Save` 或 `-Discard`。目标稿已关闭时报告并跳过，不切换到另一份稿。
**注意**：只有在已确认透明加密环境或保存返回明确提示时，才说明落盘/交付限制（见 [encryption.md](encryption.md)）；未确认环境时不推断密文。`save` 会自动剥掉页面接管标记、存完再贴回。

> 状态：**v1.40 实测通过**。

---

## 10. 怎么验证改对了（一次 `read` 就够）

v1.40 起 `read` 的每个 shape 多三个可直接判读的字段（真机已验证），v1.41 起字体字段扩成**三件套**，v1.42 再加**字色与加粗**：

- `fill`：`#RRGGBB` 字符串；无填充 / 透明为 `null`；**没有文字的图片/形状也可能是 `null`**；
- `font`：中文字面字体名；v1.41 起**取不到才回落到西文名，不再返回空串**；**没有文字的形状没有这个键**；
- `fontFarEast` / `fontLatin`：中文字体 / 西文字体（v1.41 新增）——判断"中文实际用的哪个字体"看 `fontFarEast`；
- `size`：字号（pt，数字）；**没有文字的形状没有这个键**；WPS 取的是整段 `TextFrame.TextRange.Font.Size`，**混排时会返回首个 run 的字号**（不代表每一行）。
- `textColor`：字色 `#RRGGBB` 字符串（v1.42 新增）；取不到为 `null`；**混排取首个 run 的颜色**（与 `size` 同口径）；
- `bold`：`true` / `false`（v1.42 新增）；**混合 run（部分加粗）为 `null`**，看到 `null` 就先 `format` 统一再加粗。

`name` / `ph` / `type` / `l` / `t` / `w` / `h` / `text` 沿用旧字段（注意 `l/t/w/h` 是**字符串**，`type` 是数字字符串，`ph` 是 `"title"`/`"body"`/数字/`null`）。

```
woc.ps1 ppt read -Doc "D:\稿\汇报.pptx" -From 3 -Count 1
```

返回（节选，只看第 3 页）：

```json
{"ok":true,"result":{"name":"汇报.pptx","slides":9,"from":3,"to":3,
 "items":[{"i":3,"layout":"12","shapes":[
   {"i":1,"name":"图片 3","type":"13","ph":null,"l":"0.0","t":"0.0","w":"480.0","h":"540.0","text":"","fill":null},
   {"i":2,"name":"cap-photo","type":"17","ph":null,"l":"504.0","t":"404.0","w":"420.0","h":"96.0",
    "text":"左岸生态护坡（2026 年 4 月）","fill":null,"font":"微软雅黑","fontFarEast":"微软雅黑","fontLatin":"Arial","size":14.0,
    "textColor":"#404040","bold":false},
   {"i":3,"name":"divider-1","type":"1","ph":null,"l":"80.0","t":"200.0","w":"800.0","h":"3.0","text":"","fill":"#EDA103"}]}]}}
```

- **验配色**：`shapes[].fill == "#EDA103"`，一眼定论；
- **验字色/加粗**：`textColor == "#404040"`、`bold == false`（v1.42）；`bold:null` 说明该形状内混排（部分加粗）；
- **验字体/字号**：`font` / `fontFarEast == "微软雅黑"`（中文实际字形看 `fontFarEast`）、`size == 14.0`；`fontLatin` 用来确认西文部分；
- **验文字**：`text` 与意图一致（读回被截到 160 字；多行是真 `\n`）；
- **验版式几何**：`l/t/w/h`（出页、压字、越界都由它们判）。
- `read` 没有 `-Slide`：看单页用 `-From N -Count 1`；整稿一次最多 30 页，会分页。

**不要**为了看配色/字体去解包 pptx XML、用 python/zipfile 读 pptx、或用 System.Drawing 扫像素——在已确认的透明加密环境中被 WPS 保存过的文件落盘可能是密文（未确认环境时不推断加密），那些路要么开不了、要么算错，还白烧 5–10 步；直接看 `read` 返回的 `fill`/`font*`/`size`/`textColor`/`bold`/`l/t/w/h`/`text`。

> 状态：**v1.42 实测通过**（`fill` 自 v1.40、`font`/`fontFarEast`/`fontLatin`/`size` 字体四件套自 v1.41、`textColor`/`bold` 自 v1.42；本次审计的「配色验证」正是这一步该取代的 8–18 步自证）。

---

## 11. 常见组合（照顺序照抄）

### ① 给现有稿加一页与现有版式一致的内容页（实测 1–2 条命令）

```json
{"ops":[
  {"cmd":"slide","doc":"D:\\稿\\汇报.pptx","action":"dup","index":5,"at":6},
  {"cmd":"text","doc":"D:\\稿\\汇报.pptx","items":[
    {"slide":6,"shape":"Title 1","expect":"右岸","text":"左岸护坡"},
    {"slide":6,"shape":"TextBox 4","expect":"2026 年 4 月","text":"2026 年 5 月完成 0.8 km"}]}
]}
```
一条 `woc.ps1 ppt batch -Ops ... -StopOnError` 搞定。**`dup` 出来的形状名与源页相同**（同名页用 `read -From 6 -Count 1` 确认）。

### ② 一页「照片 + 文字」（batch：image + textbox + shape 色条）

```json
{"ops":[
  {"cmd":"image","doc":"D:\\稿\\汇报.pptx","slide":3,"path":"D:\\稿\\图\\现场.jpg","l":0,"t":0,"w":480,"h":540},
  {"cmd":"shape","doc":"D:\\稿\\汇报.pptx","slide":3,"action":"add","type":"rect","l":480,"t":0,"w":12,"h":540,"fill":"#EDA103","name":"bar-1"},
  {"cmd":"textbox","doc":"D:\\稿\\汇报.pptx","slide":3,"text":"左岸生态护坡","l":516,"t":120,"w":400,"h":80,"size":28,"bold":true,"color":"#053B58","name":"h-photo"},
  {"cmd":"textbox","doc":"D:\\稿\\汇报.pptx","slide":3,"text":"2026 年 4 月完成 1.2 km，坡比 1:2.5","l":516,"t":212,"w":400,"h":120,"size":16,"color":"#333333","name":"p-photo"}
]}
```
（更省事的等价写法：`-Preset split -Items split.json`，见第 7 节。）

### ③ 批量改文字 = **一次** `text -Items`

见第 5 节。10 处文字只花 1 条命令；不要 for 循环发 10 条 `text`。

### ④ 改配色 = `font -Font`（全稿字体）+ `batch` 里多条 `format`（逐形状色/号）

```
woc.ps1 ppt font -Doc "D:\稿\汇报.pptx" -Font "微软雅黑"
```
```json
{"ops":[
  {"cmd":"format","doc":"D:\\稿\\汇报.pptx","slide":1,"shape":"Title 1","color":"#053B58","size":40},
  {"cmd":"format","doc":"D:\\稿\\汇报.pptx","slide":1,"shape":"正文 2","color":"#333333","size":18}
]}
```
配色**先看 `theme -Detect`**（采本稿真实画面色，别用模板默认色）。

### ⑤ 整套验收 = `check` + **最多 1 轮** `render`

```
woc.ps1 ppt check -Doc "D:\稿\汇报.pptx"
woc.ps1 ppt render -Doc "D:\稿\汇报.pptx" -Overview -Out "D:\稿\验收"
```
`check` 的 `summary.blocker==0` 是主判据；`render` **至少 1 次、至多 1 轮**（`-Overview` 一屏 6 页，或只渲 ≤4 页）。要证明改动范围才用 `diff -Since <snapshot 标签>`；**「关掉重开再渲染比对像素」只在怀疑没落盘时做**（v1.40 审计：自证 8–18 步是第二大空转）。

---

## 12. 键名总表（写 JSON 前的最后一眼）

| 命令（helper `cmd`） | 必需键 | 常用可选键 |
|---|---|---|
| `image` | `doc` `slide` `path` | `l` `t` `w` `h` `fit`（`cover`/`contain`，配 `w`/`h`，v1.42） |
| `textbox` | `doc` `slide` `text`\|`textFile` | `l` `t` `w` `h` `name` `margin` `font` `size` `bold` `italic` `color` `align` |
| `shape`（add） | `doc` `slide` `type` | `l` `t` `w` `h` `fill` `line` `text` `name` `font` `size` `bold` `color` `align` |
| `shape`（delete） | `doc` `slide` `name` | — |
| `text` | `doc` `items[]` | 单条形式：`slide` `shape`\|`shapeIdx` `expect` `text`\|`textFile` |
| `format` | `doc` `slide` `shape`\|`shapeIdx` | `font` `size` `bold` `italic` `color` `align` `fill` |
| `slide`（add） | `doc` | `at` `preset` `layout` `title` `subtitle` `number` `items` |
| `slide`（dup） | `doc` `index` | `at` |
| `save` | `doc` | `as` |
| `close` | `doc` | `save`（仅 CLI 的未保存关闭用 `-Save`/`-Discard`；编辑批次不要放 `close`） |
| `read` | `doc` | `from` `count`（无 `slide`）；返回的 shape 回读字段：`fill` `font` `fontFarEast` `fontLatin` `size` `textColor` `bold` `l/t/w/h` `text` |

**错误速查**：`ANCHOR_MISSING`（`expect` 前缀不符，整批未改）｜`BAD_ARGS`（缺键/类型不存在，例如 `type:"line"`）｜`NOT_OPEN`（这份稿没被 `open`）｜`TIMEOUT`（等待 WPS 恢复后先回读，确认是否已生效）｜`COM_ERROR`（WPS 忙或图片加密）。
