# 百度网盘技能内部地图

本文说明当前代码的边界和已观察到的接口契约。百度页面与接口会变化；这里的历史观察是排障线索，不是线上保证，也不构成使用真实账号试验的理由。**离线测试只替换外部边界。**

## 1. 当前实现模块与调用方向

| 文件（相对技能根） | 职责 |
|---|---|
| `scripts/pan.cjs` | 薄入口：把 `process.argv.slice(2)` 交给 `runCli`，只把退出码传出。不在加载时解析 playwright-core。 |
| `scripts/lib/pan-cli.cjs` | 参数预检、命令兼容、一次 profile 锁、延迟加载默认浏览器/服务、把参数接到真实 service、退出码、脱敏后的可读或 `--json` 输出。 |
| `scripts/lib/pan-service.cjs` | 生产编排：会话检查、导航、分页列表、目标快照复核、上传/下载、分享与撤销、一次性计划、匿名复核、逐项账本。 |
| `scripts/lib/walk.cjs` | 有界任务池的只读目录遍历；队列出清且无在途任务才结束；只允许并发档 1/2/4/8；有限重试，错误保留为不完整。 |
| `scripts/lib/pan-core.cjs` | 纯判断：路径、分页收集/重复页/上限、目标唯一性、分享状态等。 |
| `scripts/lib/file-validator.cjs` | 下载临时文件、有限头读签名、错误页/截断判断、原子安全落盘、不覆盖旧文件。 |
| `scripts/lib/share-verify.cjs` | 共享匿名验证器：可信分享 URL、专用提取码控件、正/反/未知证据。 |
| `scripts/lib/plan-store.cjs` | 本机确认计划：绑定命令/范围快照/时效，一次性消费。 |
| `scripts/lib/paths.cjs` | 默认数据根 `~/.dsh/baidu-pan` 与 `BAIDU_PAN_HOME` 覆盖；与登录脚本历史默认一致。 |
| `scripts/lib/pw.cjs` | 动态解析本机 playwright-core；找不到退出 20。只在参数预检后实际启动浏览器时加载。 |

`pan.cjs` 保留原命令入口；`share-check.cjs` 是独立匿名检查入口；`pan-login-headed.cjs` 是用户自己登录的可见窗口脚本。测试在 `tests/` 不发布，用模拟浏览器/接口/时钟走实际 CLI、service、validator 与文件落盘。

## 2. 数据目录与变量

- 数据根：`BAIDU_PAN_HOME` 或 `%USERPROFILE%/.dsh/baidu-pan`；profile 为 `<root>/browser-profile`，截图 `<root>/shots`。
- 运行时文件：`download-ledger.json`、`upload-ledger.json`、`share-ledger.json`、`share-results.json`、`share-cancel.json`、`share-list.json`、`share-list.md`、`share-result.json`、`shares.json`、`search-result.json`、`search-dir-result.json`、`confirmation-plans/`。分享清单含真实链接/提取码，限于本机按授权交付。
- CLI 普通日志和 `--json` 不回显链接、提取码、token、cookie、个人资料；完整交付物只写受限本地文件。JSON 中 URL 文本也脱敏，敏感键直接移除。
- 默认业务有效期 `7` 天，允许 `1|7|30|365|0`（0 永久）。确认计划默认有效约 10 分钟且只消费一次；分享提取码为无歧义字符集的 4 位，用户自选的 4 位字母数字会预检。

## 3. 鉴权与只读元数据

浏览器上下文加载已授权 profile；通用 `bdstoken` 由已登录页面同源取用，只在进程内使用，不打印、不落盘。代码请求示例均以通用令牌 `<token>` 表示。

### 3.1 `/api/list`

```text
GET /api/list?order=name&desc=0&showempty=0&web=1&page=<page>&num=<n>&dir=<urlencoded>&bdstoken=<token>&clienttype=0&app_id=250528&channel=chunlei
→ {"errno":0,"list":[…],"has_more":0|1,"count":…}
```

返回权威名称、`fs_id`、`size`、`isdir`、路径等，供目标消歧与验证。不能假设一页足够，也不能仅拿 DOM 项数对齐。当前 `apiListAll` 先收集分页：按稳定 ID 去重；满页却无新增、重复页、错误响应、超时或达到页数/总数保护上限都标不完整。只有可信结束条件满足才 `complete:true`。任何依赖完整候选的写入都会在继续前阻断。

- `list all` 走根目录本接口分页。非 `all` 分类是页面 hash 驱动 DOM，仅浏览用，当前明确 `scanComplete:false`、退出 6，不作为完整清单或写入依据；图片走独立 timeline，明确不支持。页面分类值是数字（`all=all, video=1, audio=2, doc=4, other=6, bt=7`），在 `scripts/lib/pan-service.cjs` 的 `CATEGORY_VALUES`/`CATEGORY_NAMES` 间双向转换；状态以 CLI 名称输出并另带 `categoryValue`。列表主表常驻容器 `div.wp-s-pan-list.s-pan-list-loading` 不算加载；只有真实可见的活动 loading/skeleton/`aria-busy` 阻断就绪。非 `all` 分类的 `categoryReady` 还要求 `listSettled`：有可见列表行且无活动 loading 即就绪，不必等接口；空态是负结论，必须同时有可信主表空态、无活动 loading/skeleton，以及本分类 `/api/categorylist?category=<数字>&num=100&page=1...` 成功响应（`errno:0` 且 `info:[]`），并连续 3 次轮询稳定。导航后首次空态可能是渲染前假空（实测顺序为初始空态→骨架屏→最终状态），不能仅凭 hash 或第一帧空态接受。接口 `info` 非空而 DOM 空、或接口 `info` 为空而 DOM 有行时，返回 `nav-inconsistent`；超时 `nav-not-ready`、错分类 `nav-mismatch`，均以退出 6 阻断且不输出文件。DOM 只渲染可见的约 33 行而接口每页 100 条，数量不等本身不算矛盾，清单仍保持 partial。
- 历史字段观察：文件 `md5` 可能是编码变体，不能直接等同本地标准 MD5；具体以内容比较能力为准。

### 3.2 `/api/search`

```text
GET /api/search?…&key=<关键词>&dir=/&recursion=1&page=<page>&num=100&order=time&desc=1&bdstoken=<token>
```

历史观察：索引是分词模糊召回；`dir` 只有 `/` 可靠，子目录参数可能静默返回 0；每词召回可能达到固定上限而漏项；反复取页可能重复同一批。当前 `search` 对召回做本地文件名/路径过滤，记录接口召回数、过滤命中数、页数。目标解析（`resolve` 以及 `download`/`share` 的关键词入口）走常规快速路径：逐词分别查索引，按 `路径+fs_id` 去重后在本地对文件名做 AND 收窄；只有索引完整且唯一精确命中才继续，再由父目录的完整分页快照核对。索引撞上限、无法确认完整或存在歧义时状态 `index-capped`/不完整或不唯一，直接阻断写入，不断言“网盘没有”；不会为了解析一个词而静默全盘遍历。完整遍历只用于 `search-dir` 这类显式范围命令。

`search-dir` 从指定远端目录调用 `/api/list` 递归，借助 `walkRemote` 有界并发取全。任何页/目录错误都会使整次扫描不完整，只展示已知结果，且不能为后续写入背书。

## 4. 上传、下载与导航

### 4.1 导航和精确目标

下载/上传的 UI 从主 frame 的真实页面状态判断当前位置：必须是 HTTPS `pan.baidu.com`、pathname 为 `/disk/main`，hash 路由为 `#/index?...`，再综合 path/category 判断。目录就绪不要求上传控件存在；只有上传前才额外要求专用 `input[type=file][name=html5uploader]` 就绪。分类读取只依赖可信来源、路由、数字分类值反向解析一致、且列表行或可见空态 `listSettled`，不依赖上传控件；常驻 `s-pan-list-loading` 容器不算加载，活动 loading/skeleton 阻断行与空态。有行且无活动 loading 可直接接受；空态还必须同时有本分类 `/api/categorylist` 成功且 `info:[]` 的证据并连续稳定，导航后第一帧空态不能当空。`gotoCategory` 同时观察本分类响应；接口 `info` 非空而 DOM 空、或接口 `info` 为空而 DOM 有行，报告 `nav-inconsistent`；`listDirectory` 使用同一次匹配就绪快照中的 `names`，避免二次读取混入其他分类。`gotoCategory` 把英文名映射为页面数字值后导航，无有效证据超时报告 `nav-not-ready`，最终落到另一分类报告 `nav-mismatch`，都不读文件。程序用重新读取且路径一致的目录快照判断导航；下载等待新目录行与改动前目录兼容，上传等待新目录视图不残留旧行，陈旧视图或重定向都阻断。HTTP 取 token、JSON 请求及响应体读取共用中止信号和总超时，挂起会中止且不盲目重发写请求。`resolve` 对关键词只接受完整候选中的唯一精确匹配；`--remote-path` 直接查父目录并核对，配合 `--fs-id` 同时验证名称/ID，写入前再次核对快照。索引或分页不完整时不猜；父目录同名多候选也拒绝。关键词解析使用逐词索引与本地 AND，完整遍历只用于显式目录范围，不是解析兜底。

### 4.2 下载

页面右键文件行后监听浏览器下载事件，先由 `saveAs` 写同目录隐藏临时文件；不把最终名直接交给浏览器。`file-validator.cjs` 是下载结果唯一信任 gate：核对接口大小，读取有限字节检查已知签名（PDF、ZIP 族、JPEG/PNG、OLE2 等），识别 HTML 错页和截断；未识别类型只提出“大小已核、签名未知”的有限声明。通过才以安全方式落盘；默认绝不覆盖现有同名文件。`download-dir` 在目录树完整时才开始，按有界并发、组内导航并保持本地相对结构；汇总 done/skipped/failed，不把校验失败叫完成。临时文件仅清理本次归属部分。

### 4.3 上传

上传用网页专用的普通文件 input（`input[type=file][name=html5uploader]`，选择器取首个匹配，不以可见性作为筛选），不是文件夹 `webkitdirectory` 或种子控件，并且上传前先分页读取**实际目标目录**。目录不存在时先查后逐级创建，空目录也要核对；已有目录不重复 create。`upload-dir` 的目标根目录列表返回 `errno=-9` 时先创建并核验根目录，再重新完整列举后才上传；其他接口错误、分页不完整或创建失败仍阻断且零上传。上传后核验名称精确相等、字节数一致、ID 属于本次新出现（非上传前已有 ID），同名副本、改名或响应声称“上传完成”均不算成功。`upload-dir` 用逐级建目录、逐文件上传并记录，默认串行（`--concurrency` 仅目录遍历/下载目录，不是上传选项，允许档 1/2/4/8）。同名默认退出 7，只有显式 `--force` 才允许新增副本；未知逐项保存，不能靠再次上传试错。

## 5. 分享接口与匿名验证

### 5.1 创建和查记录（仅作接口地图）

```text
POST /share/set?…&bdstoken=<token>
body: fid_list=[<fs_id>]&period=<1|7|30|365|0>&pwd=<4位>&channel=chunlei&schannel=4
→ errno=0 时可能包含 link/shorturl/shareid/expiretime；历史上没有可靠的 pwd 回显字段

GET /share/record?web=1&app_id=250528&page=<page>&num=<n>&order=ctime&desc=1&is_batch=1&bdstoken=<token>
→ errno、count、list（shareId、shortlink、passwd、expiredType、fsIds、typicalPath、到期字段等）
```

端点名是 `/share/set`、`/share/record`、`/share/cancel`，不带 `/api` 前缀。`share` 与 `share-dir` 单条创建前必须已有唯一目标，发出后记 `attemptId`；`share-dir` 对每个目标按 ID 创建、逐条即时记账，服务端接受只记 `created`。创建响应无法证明访客可用，也不因缺字段就重试创建。通过新分享记录与创建前快照的差集核对时，只把证据当候选对账。

`shares` 分页并去重；`count` 可能随时间减少。历史字段里 `expiredType === -1` 可作已失效依据之一，`lastExpireTime===0` 同时可能表示永久或失效，不能单凭它判断。字段缺失、接口不全、彼此矛盾时返回不完整/未知。`--limit` 是显式截断，`limited` 会标出；筛选不冒充完整快照。

### 5.2 一次性确认与撤销

`share-dir`/`share-cancel` 在未确认时只读并写本机计划（不提交远端写入），返回 `need-confirm`/退出 9：计划包含命令、范围、目标 ID/路径/大小或分享快照、时效。确认执行必须相同范围/参数 + `--yes` + **本次预览返回的**计划 ID；缺少 `--plan` 不消费、不借用最近一次同范围计划，只重发一份新的待确认预览。同一命令同一范围再次生成预览会让未使用旧计划失效（`plan-superseded`），旧计划号不能执行。服务在提交前重新取当前目标并逐项比对；列表不完整、任一目标变化、计划过期/重用/不匹配都零写入。批量分享任何一条目标未能核对，整批不提交；提交后逐条保存，成功后还要匿名复核。`share-cancel` 单条、多条、`--expired` 走同一套预览/确认；过期清理也只作用预览列出的已失效记录，不顺手撤销有效分享。非 JSON 文本也给出计划 ID、目标、范围、期限、后果并声明本次未提交，不会把 `need-confirm` 新预览写成“已尝试”。逐条计数时 `verified ⊆ created`：匿名复核通过者是已接受创建者的子集，不把两个数字相加当总数。

撤销调用 `/share/cancel`（`shareid_list=[…]`），回调 `errno:0` 只表示接受。之后重新拉分享记录核对清单变化并核验链接确已失效；记录可能被自动清理，证据不足标未知/部分，不伪造成功。确认计划不是重试凭据：提交开始后记录已消费，异常未知不再重复提交。

### 5.3 匿名分享检查与共享验证器

- 生产 `share-check` 和创建后的 `shareByFsid` 复核共用 `share-verify.cjs`。仅接受 HTTPS `pan.baidu.com` 的 `/s/<token>` 或带非空 `surl` 的 `/share/init`，拒绝账号信息/端口等；重定向后的页面再次核验来源。
- 提取码只写入 placeholder 明确指出“提取码”的专用可见控件；不填普通文本框。正向：同源 `/share/verify` 成功且 `/share/list` 成功并匹配目标名/title；独立 `share-check` 未提供目标名时，验证被接受且列表成功即可判 `verified`，提供目标名时仍按名称核对。真实环境 `/share/verify` 响应正文可能因 CDP 资源释放不可读（`Network.getResponseBody` 报 No resource with given identifier found）；此时 `/share/list` 成功且页面已进入分享内容页可作正证，明确验证失败或验证码仍不通过。反向：创建后复核改填一个与真实码不同的码，得到接口非零错误与明确的错误提示证据；只凭“页面没前进”不是拒绝。
- 需要验证码、网络超时、解析失败、普通页面、目标不匹配、验证码恰与旧对照相同等情况均不能误分类成通过；证伪也需证据。若错码也能进入，验证器结论判失效。分享内容页几秒后弹出的手机号登录框可能含“请输入验证码”，这不等于安全验证，不能据此判 captcha。匿名上下文在 `finally` 关闭；截图默认关闭，仅显式开启时以消毒任务 ID 命名。

## 6. 页面与依赖的运维提示

- 百度同名冲突历史上会生成带后缀副本而非覆盖；目录 create 也可能悄悄改名。当前实现用查后建、核对实际路径、上传差集来识别，不靠 `errno:0` 单字段。
- 同一 profile 只能由一个进程使用。错误码、锁和退出原因区分 profile 占用与未登录；不要用“重新登录”处理锁冲突，也不要删除 profile。需要并发测试时每个 run 独立 `BAIDU_PAN_HOME` 与输出。
- 本机有 `playwright-core` 缺失/版本与浏览器 revision 不一致时，先核对动态解析到的路径和已装浏览器；只读排障，不自动联网安装或改依赖。
- 删除/移动没有暴露为常规命令；任何涉及破坏性的后续能力都需另行审批与完整预览，不在本技能默认范围内。
