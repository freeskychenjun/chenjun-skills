# 百度网盘网页版接口地图

本 skill 默认**驱动网页 UI**（稳），但这些内部接口已验证可用，适合排障或将来改造成纯 API 方案。
下文所有"实测"均为本机真实抓包/调用结果。

## 通用约定

- 来源：`pan.baidu.com` 页面内 `fetch(..., { credentials: 'include' })`（同源，自动带 cookie）。
- 登录态：`BDUSS` / `BDUSS_BFESS` / `STOKEN` / `STOKEN_BFESS` cookie，存在数据目录的 `browser-profile` 里。
- 通用查询参数：`app_id=250528&web=1&clienttype=0&channel=chunlei`
- **鉴权令牌 `bdstoken`**：
  ```
  GET /api/gettemplatevariable?clienttype=0&app_id=250528&web=1&fields=["bdstoken","token","uk","isdocuser"]
  → {"errno":0,"result":{"bdstoken":"005a…","uk":3912697430, ...}}
  ```
  大多数 `/api/*` 与 `/share/*` 接口只需 cookie + `bdstoken`，**不需要签名**。

## 全盘搜索（不是「列目录」，是关键字搜索）

```
GET /api/search?clienttype=0&app_id=250528&web=1&channel=chunlei&bdstoken=<tok>
    &key=<关键词>&dir=/&recursion=1&page=1&num=100&order=time&desc=1
→ {"errno":0,"has_more":0,"list":[{server_filename, path, size, fs_id, isdir, server_mtime, md5, category}, …]}
```

- 只需 `bdstoken`，**不需要 `sign`**（与 `/api/list` 一致）。`recursion=1` 才是全盘递归；`dir` 默认 `/`。
- ⚠️ **`dir` 参数只有 `/` 有效**：实测同一关键词（四方井）`dir=/4-工作`、`/4-工作/`、`/4-工作/历年项目/` **全部返回 0 条**，而 `dir=/` 返回 474 条。
  即给子目录 = 静默"搜不到"。想按目录收窄，只能在本地按返回的 `path` 过滤。
- ⚠️ **`page` / `num` 会被服务端忽略**：实测 `num=100` 仍然一次返回 **474 条**，而且 `page=2..20` 把**同一批 474 条原样再返回一遍**，`has_more` 始终为 0。
  教训：曾按「本页条数 < num 就停」写循环，结果把结果重复了 20 倍（474 → 9480），扩展名统计全变成 20 的倍数才露馅。
  **终止条件必须用 `has_more === 0` 或「本页无新增 path」**，并对 path 去重。
⚠️ 命中是**分词模糊**匹配，不是「路径/文件名含完整关键词」：关键词「四方井」的 444 个命中文件里，有 8 个
（`四方村1.jpg`、`225走四方 韩磊.mp3`、`4右干渠四方坪遂洞新结构_Plot.dwg` …）**路径与文件名都不含**完整关键词，只是分词撞上了。
⇒ 「接口召回」不等于结果：调用方必须自己按 `server_filename` 再收窄一道（`pan.cjs` 的 `findTargets` 就干这个）。
- ⚠️ 走的是**百度搜索索引**，可能不包含未索引/刚上传的文件——所以「搜到 0 条」不等于「网盘里没有」。
  验证方式：拿命中路径里的相关子树用 `/api/list` 递归遍历做交叉比对（实测 76 个根目录 / 1730 个目录，与搜索结果零漏差）。

## 文件列表（权威元数据）

```
GET /api/list?clienttype=0&app_id=250528&web=1&dir=/&order=name&desc=0&showempty=0&page=1&num=500&bdstoken=<tok>
→ {"errno":0,"list":[{"server_filename":"…","fs_id":…,"size":…,"isdir":0,"md5":"…","path":"/…","category":3}, …]}
```

- **不需要 `sign`**，只要 `bdstoken`。这是唯一能拿到权威 `size`/`md5`/`fs_id`/`path` 的接口，
  因此被用作下载校验的"期望值"来源。
- ⚠️ **`/api/list` 的条目数与页面 DOM 读到的项数并不相等**（实测 12 vs 13，DOM 多出"共享给我的文件夹"这类非 list 项）。
  **不要拿两者数量对齐当判据。**
- ⚠️ 返回的 `md5` 是百度的**变体编码**（实测值含非十六进制字符 `q`），**不能与标准 MD5 直接比较**。
  校验内容一致性要用"上传后再下载回来做哈希比对"，别指望这个字段。

## 下载：两步链路

```
① GET /api/download?clienttype=0&app_id=250528&web=1
      &fidlist=[<fs_id>]&type=dlink&vip=2&sign=<签名>&timestamp=<秒级时间戳>
   → 返回 dlink
② GET https://d.pcs.baidu.com/file/<md5>?fid=<uk>-250528-<fs_id>&rt=pr
      &sign=<另一签名>&expires=8h&chkv=1&chkbd=1&chkpc=et&vip=2&…
   → 真正的文件字节
```

- ⚠️ **`/api/download` 必须带 `sign` + `timestamp`，否则 `errno=2`。**
  `sign` 由页面 JS 现算且**随 timestamp 变化**（抓到的任何一个几秒后即失效）——**抄一次无效**。
  要走纯 API 必须从页面 JS 逆出签名算法（未做）。
- 所以下载**走 UI**：右键文件行 → 点右键菜单项（`.wp-s-ctx-menu__item-text`，文本「下载」）→ 监听 Playwright `download` 事件 → `saveAs`。
  页面里那些下载按钮默认 `w:0,h:0` 隐藏（hover 才现），**右键菜单是最稳的入口**。

- ⚠️ **先导航到文件所在目录再右键**：`https://pan.baidu.com/disk/main#/index?category=all&path=<urlencode(目录路径)>`（实测有效）。
  根目录列表里**点不到**子目录里的行 —— 早期版本因此只能下载根目录的文件。

## 上传：四步链路（都只要 bdstoken）

```
① POST /api/precreate?rtype=1&bdstoken=…                          预上传
② POST https://<host>.pcs.baidu.com/rest/2.0/pcs/superfile2
        ?method=upload&app_id=250528&channel=chunlei&web=1&path=%2F<文件名>&…   真正的字节传输
③ POST /api/rapidupload?rtype=1&bdstoken=…                        秒传判定
④ POST /api/create?isdir=0&rtype=1&bdstoken=…                     落库成文件条目
```

- **上传比下载更适合纯 API 化**：这一串都不需要签名。
- UI 入口：页面有 **4 个** `input[type=file][name=html5uploader]`：
  | 序号 | 特征 | 用途 |
  |---|---|---|
  | 0 | 可见，`accept=*/*` | **普通文件上传（要用这个）** |
  | 1 | 隐藏，`accept=*/*` | 另一个普通上传实例 |
  | 2 | 隐藏，`webkitdirectory` | 上传**文件夹** |
  | 3 | 隐藏，`accept=.torrent` | 只收种子 |
  选错会变成"上传文件夹"或只收种子。`setInputFiles` 注入后轮询 `/api/list` 验证。
- ⚠️ **同名文件百度不覆盖，而是生成 `xxx(1).pdf` 副本。**

## 分享

### 创建

```
POST /share/set?clienttype=0&app_id=250528&web=1&channel=chunlei&bdstoken=<tok>
Content-Type: application/x-www-form-urlencoded
body: fid_list=[<fs_id>]&period=<1|7|30|365|0>&pwd=<4位>&channel=chunlei&schannel=4

→ {"errno":0,"link":"https://pan.baidu.com/s/<shorturl>","shorturl":"…","shareid":…,
   "expiredType":7,"expiretime":…,"qrcodeurl":"…&pwd=nrj1&…"}
```

- ⚠️ **端点没有 `/api` 前缀。** `/api/share/set` 与 `/api/share/pset` 都是 **404**。
- ⚠️ **成功响应里没有 `pwd` 字段**（只有 `qrcodeurl` 里带了 pwd）。
  想确认真实提取码，去查 `/share/record`，别信创建响应的回显。
- **零副作用端点探测法**：拿**空的 `fid_list`** 打候选端点，
  谁的返回是 JSON 参数错误（`{"errno":2,"show_msg":"path_list or fid_list param need"}`）谁就是对的；
  404 的直接排除。这样在不知道端点时也不会误建分享。

### 查权威记录（我的分享）

```
GET /share/record?channel=chunlei&clienttype=0&app_id=250528&num=100&page=1&web=1&order=ctime&desc=1&is_batch=1
→ {"errno":0,"count":66,"list":[{"passwd":"nrj1","shortlink":"https://pan.baidu.com/s/…",
    "shorturl":"…","shareId":4673702756,"status":0,"oriExpiredType":7,"lastExpireTime":…,
    "fsIds":[…],"ctime":…}, …]}
```

**查真实提取码/状态以此为准。** 对应 UI 是 `https://pan.baidu.com/disk/main#/share/my`。

### 撤销

```
POST /share/cancel?clienttype=0&app_id=250528&web=1&channel=chunlei&bdstoken=<tok>
body: shareid_list=[<shareId>]        → {"errno":0}
```

（`/share/delete`、`/api/share/cancel` 均 404。）撤销后访问链接返回"啊哦，你来晚了，分享的文件已经被取消了"。

### 访客侧（匿名）

```
POST /share/verify?...&surl=<shorturl 去掉首字符>&channel=chunlei&web=1&app_id=250528   body 含提取码
  成功 → errno=0 ；错码 → errno=-9（页面显示「提取码错误」）
GET  /share/list?web=5&app_id=250528&desc=1&page=1&num=20&order=time&shorturl=<surl>
  → {"errno":0,"title":"/<文件名>","list":[…],"expired_type":7,…}
```

- 注意分享链接 `/s/1rUCRU6_…` 进到提取码页后，URL 里的 `surl` 会**去掉首个字符**（`rUCRU6_…`），属正常行为。

## UI 结构速查（驱动网页时用）

| 元素 | 选择器 |
|---|---|
| 文件行 | `tr.wp-s-pan-table__body-row`（内含 `[class*=file-name]`） |
| 文件名 | `[class*=file-name]`（实测类名 `wp-s-pan-list__file-name`） |
| 右键菜单项 | `.wp-s-ctx-menu__item-text` / `.wp-s-ctx-menu__item` |
| 上传 input | `input[type=file][name=html5uploader]`（取第 0 个） |
| 分享对话框 | `.share-dialog-warp` / `.wp-s-share-hoc__dialog` |
| 有效期单选 | `.share-dialog-warp .u-radio-button__inner`（默认选中 **30 天**） |

主界面路由：`https://pan.baidu.com/disk/main#/index?category=all`；
我的分享：`#/share/my`。

## 分类（实测 2026-09-30）

左侧分类导航是 JS 驱动（href 全是 `javascript:;`），分类值只能**点击后读 `location.hash`** 取得。
逐个点过一遍的实测映射：

| 导航项 | hash | 备注 |
|---|---|---|
| 文档 | `#/index?category=4` | |
| 视频 | `#/index?category=1` | |
| 音频 | `#/index?category=2` | |
| 其它 | `#/index?category=6` | |
| 种子 | `#/index?category=7` | 该账号 0 项 |
| **图片** | `#/timeline` | **不是 category 索引，是独立视图** |

- ⚠️ **`/api/categorylist?category=1..5` 实测一律返回 `errno=0` 但 0 条**，走不通。分类只能用页面 hash。
- ⚠️ **图片** 走 `#/timeline`，DOM 与列表页不同（`file-name` 选择器取不到），
  故 `pan.cjs list` **不支持图片**，传 `image` 会明确报错而不是静默退回 `all`。

## `/api/list` 支持子目录（实测）

```
GET /api/list?...&dir=/4-工作&…&bdstoken=…   → errno=0，返回该目录 12 项真实内容
```

⇒ 列子目录**不必驱动 UI**。注意这与 `/api/search` 的 `dir` 行为**相反**：
`/api/search` 只认 `dir=/`，给子目录会**静默返回 0 条**（见 pitfalls 4.7）。两者别混。

## 另外两个可用接口（实测 errno=0）

- `GET /api/quota?...&checkfree=1&checkexpire=1&bdstoken=…` → 容量。
  响应字段是 `free` / `expire` / `recyclestatus` / `sbox_total` 等，**注意没有 `list` 字段**。
- `GET /api/recycle/list?...&page=1&num=10&bdstoken=…` → 回收站列表（实测 10 条）。

（`/api/listrecursion` 实测只返回根目录 13 项，**并非真递归**，别指望它。）

## ⚠️ 同名冲突的统一策略：自动加时间戳改名（实测 2026-09-30）

**这是本 skill 里最容易吃亏的一条。** 百度遇到同名冲突**不覆盖、不报错**，而是**自动加时间戳后缀**：

```
POST /api/create  body: path=/X&isdir=1     # 而 /X 已存在
→ {"errno":0, "path":"/X_20260930_083449", ...}     ← errno 是 0！路径却被改了
```

实测**目录和文件都会**这样被改名。推论与后果：

- **绝不能"用 create 来确保目录存在"** —— 每次都会堆出一个 `xxx_YYYYMMDD_HHMMSS` 垃圾目录。
  必须先 `GET /api/list?dir=<父>` 查存在性，**不存在才** create。
- **create 之后必须核对返回的 `path` 等于请求的 `path`**；不等就是发生了改名，应作为错误上报。
- 上传文件同理：落库后用 `/api/list` 核对**文件名完全相等**，否则就是被改名了（静默接受 = 文件被改名）。

## 建目录

```
POST /api/create?bdstoken=…&app_id=250528&web=1&clienttype=0&channel=chunlei
body: path=/a/b/c&isdir=1&rtype=1
→ {"errno":0,"fs_id":…,"isdir":1,"path":"/a/b/c",…}
```

- **能自动创建多级父目录**（`/x/y/z` 在 `x` 不存在时也能一次建成）。
- 只需 `bdstoken`，无需签名。
- ⚠️ 已存在时见上：会被改名，不是报错。

## 递归列目录

`/api/list` 只给一层，**要递归得自己逐层走**（`download-dir --recursive` / `share-dir --recursive` 就是这么做的）。
`/api/listrecursion` 不是真递归，别用。

## 删除（本 skill **不提供**命令，仅记录事实）

```
POST /api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&bdstoken=…
body: filelist=["/a","/b"]      → {"errno":0,"taskid":…}   （异步任务）
```

技能刻意不暴露删除/移动：副作用不可逆。开发期清理测试产物时用过（见 `dev/cleanup-tests.cjs`，
用**白名单硬匹配**限定可删路径，绝不做前缀匹配）。

## 上传目录：为什么不用 webkitdirectory

页面上第 2 个 `input[type=file][name=html5uploader]` 是 `webkitdirectory`，`setInputFiles(目录)`
确实能**自动建目录并保持结构**，但实测**会静默改名**：

```
上传本地 _upload_test_/sub1/b.txt    → 远端 /_upload_test_/sub1/b_20260930_083206.txt
上传本地 _upload_test2_/docs/报告A.txt → 远端 /_upload_test2_/docs/报告A_20260930_083300.txt
```

即**每个子目录里最先落库的文件会被改名**（与建目录的改名是同一机制）。所以 `upload-dir`
改用"逐级先查后建 + 逐文件上传 + 逐个核对文件名"的方式。

## 分享管理（实测 2026-09-30）

```
GET /share/record?clienttype=0&app_id=250528&web=1&channel=chunlei&bdstoken=…
     &num=100&page=1&order=ctime&desc=1&is_batch=1
→ {"errno":0,"count":43,"list":[{…39 个字段…}]}
```

常用字段：

| 字段 | 含义 |
|---|---|
| `shareId` | 撤销时用（`shareid_list=[…]`） |
| `shortlink` / `shorturl` | 完整分享链接 / 短码 |
| `passwd` | 提取码 |
| `typicalPath` | 被分享文件的路径；**已失效时会被替换成字符串 `"分享已过期"`** |
| `vCnt` / `tCnt` / `dCnt` | 浏览次数 / 转存次数 / 下载次数 |
| `oriExpiredType` | 创建时选的有效期：0=永久、7、30、365 |
| `lastExpireTime` | 到期时间戳；**但 0 既可能是"永久"也可能是"已失效"——不可单独作判据** |
| **`expiredType`** | **失效判据：`-1` = 已失效**；正常为 `0` 或 `1` |
| `typicalCategory` | 已失效时变 `-1` |

⚠️ **失效判据必须用 `expiredType === -1`**（辅以 `typicalPath === '分享已过期'`）。
用 `lastExpireTime === 0` 判"永久"会错判——实测 43 条里 25 条已失效，而它们 `lastExpireTime` 都是 0。

⚠️ **`count` 会随时间变小**：同一账号早先 `count=66`，后一天变成 43（百度自动清理过久的分享记录）。
所以取列表必须**分页 + 按 `shareId` 去重**，不能假设 `num=100` 一页拿到全部。

撤销：

```
POST /share/cancel?…&bdstoken=…   body: shareid_list=[1631425684]
→ {"errno":0}
```

（`/share/delete`、`/api/share/cancel` 均 404。）撤销后链接返回"百度网盘-链接不存在"。
实测一次创建的分享 `vCnt` 会随访问增长（例：16 → 递增），可用来判断链接被谁用过。
