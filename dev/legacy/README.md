# 百度网盘接入（本机）

> 建立于 2026-09-29。状态：**已打通，且会话持久化已验证**。

## 结论速览

| 通道 | 能力 | 结论 |
|---|---|---|
| **浏览器（本目录）** | 浏览 ✅ / 下载 ✅ / 上传 ✅ / **分享 ✅** | ✅ **现行方案**，已登录并持久化 |
| `bypy` | 仅 `/apps/bypy` 一个目录 | ⚠️ 可用但被沙箱锁死，看不到真实文件 |
| 官方 MCP | 上传 / 列表 / 搜索 / 分享，**无下载** | ❌ DSH 客户端不支持其 SSE；且没有下载能力 |
| 桌面客户端 | 全功能 | 💤 已装且已登录，但需 computer use 驱动 GUI |
| 客户端本地 API | 未知 | 🔍 网页版会探测 `localhost.pan.baidu.com:10000`，未验证 |

## 已验证事实

- 登录账号的网盘根目录含 13 项：`共享给我的文件夹`、`4-工作`、`8-我的资源`、`来自：PKJ110`、
  `7-手机文档`、`6-生活`、`我的应用数据`、`5-软件`、`文档加工`、`3-图片`、`1-读书`、`2-音乐`、`晋城往事简谱.jpg`
- 关键 cookie：`BDUSS`、`BDUSS_BFESS`、`STOKEN`、`STOKEN_BFESS`、`BAIDUID`
- **持久化验证通过**：全新进程（`node pan.cjs verify`）不扫码即可读列表 → 会话落在 `browser-profile\`
- 内部接口钥匙：`GET /api/gettemplatevariable?fields=["bdstoken","token","uk",...]` 返回 **bdstoken**，
  配合 cookie 即可直连 `/api/*` 与 `/rest/2.0/*`（通用参数 `app_id=250528&web=1&clienttype=0&channel=chunlei`）

## 文件

| 文件 | 作用 |
|---|---|
| `lib/pw.cjs` | 复用 `agent-browser` 自带的 `playwright-core@1.58.2`（免额外下载） |
| `pan.cjs` | **常用入口**：`verify` / `list [分类]` / `download <名称> [目录]` / `upload <本地文件> [网盘目录] [--force]` / `share <名称> [有效期] [提取码]`（均含独立校验） |
| `pan-login-headed.cjs` | **登录**：开可见窗口，自动轮换二维码，轮询 BDUSS 检测成功 |
| `pan-login.cjs` | 无头+聊天发码方案（v3，含可见遮罩判据与失败取证） |
| `browser-profile/` | 持久化 Chromium profile（**登录态存于此**） |
| `shots/` | 截图（`qr-latest.png` 最新二维码、`verify-fresh.png` 验证截图等） |

## 用法

```powershell
cd "D:\DSH工作区\百度网盘"

# 验证会话是否还有效（不扫码）
node pan.cjs verify

# 列文件
node pan.cjs list all      # 分类可换 image / video / doc / bt

# 下载文件（名称关键词模糊匹配；默认存到 .\downloads，可指定目录）
node pan.cjs download 晋城往事
node pan.cjs download 晋城往事 "C:\Users\Administrator\Desktop"
#   ↑ 下载后自动校验：与网盘记录的 size 逐字节比对 + 文件头魔数（JPEG/PNG/ZIP/PDF）

# 上传文件（默认拒绝同名覆盖，避免产生副本；确需传加 --force）
node pan.cjs upload "C:\Users\Administrator\Desktop\关于开展IP收敛工作的通知.pdf"
node pan.cjs upload "D:\某文件.docx" "/4-工作"      # 指定网盘目录（默认根目录）
#   ↑ 上传后轮询 /api/list 独立验证 size 一致；界面"上传完成"不作判据

# 创建分享链接（走内部接口 /share/set），创建后自动做匿名访客验证
node pan.cjs share 晋城往事                # 默认 7 天 + 随机 4 位提取码
node pan.cjs share 晋城往事 30             # 有效期: 1|7|30|365|0(永久)
node pan.cjs share 晋城往事 7 abcd         # 指定提取码
#   ↑ 结果写入 share-result.json（链接/提取码/有效期/是否通过匿名验证）
#   ↑ 随机提取码用**无歧义字符集**（剔除 i l o 0 1）——曾因生成 nrj1，用户把数字 1 看成小写 l 而报"提取码错误"
#   ↑ 验证含**反向对照**：错码必须被拒绝，否则判为验证器失效、结论作废
#   ↑ 撤销分享：POST /share/cancel （body: shareid_list=[<shareid>]）；权威记录查 /share/record（含 passwd 字段）

# 会话失效时重新登录（桌面会弹出窗口，扫码或账号/短信登录均可）
node pan-login-headed.cjs 40 5     # 参数: 最长等待分钟 轮换周期分钟
```

## 关键坑（踩过，勿重蹈）

1. **不要用 `agent-browser` 的 daemon 模式**。它的 daemon 是 shell 命令的子进程，命令一旦被 DSH 超时转后台
   或被杀，daemon 随之死亡，但 `~/.agent-browser/<session>.pid|port` 仍残留 → 后续调用静默挂起无输出。
   **改用其自带 `playwright-core` 写独立脚本**。
2. **二维码过期的判据是「可见遮罩」，不是图片是否加载**。百度过期时只盖一层
   "二维码已失效／点击刷新" 遮罩，图片 `naturalWidth` 依然正常；用它当判据会永远判"有效"、永不刷新。
   且判定必须加 `isVisible()` 门槛——否则会匹配到 DOM 里常驻的隐藏元素，陷入刷新死循环。
3. **百度那个「点击刷新」链接实测无效**（点了码不复活）。可靠做法是**重载页面重开登录框**。
4. **登录必须跑成常驻进程**。任何"截图后关浏览器"的写法都会让二维码立即失效。
5. **别把登录绑在聊天往返时序上**。二维码有效期约 10 分钟，与人看消息的延迟同量级，必然失败。
   本机有活跃交互式桌面（Session 1 / console / explorer 在跑，shell 同会话），
   直接开 `headless:false` 可见窗口让用户自己按节奏登录，只轮询 BDUSS 检测成功——彻底解耦，且不碰用户密码。
6. **同一 profile 同时只能有一个 Chromium 实例**。切换方案前先杀掉旧进程，否则 profile 锁冲突。

## 安全说明

- 登录凭据（BDUSS 等）仅存于 `browser-profile\`，等同于账号密码级别的敏感数据，勿外传、勿提交到 git。
- 撤销授权：百度网盘 App → 我的 → 设置 → 账号管理 → 账号安全管理 → 授权管理。
- 彻底清除：删除 `browser-profile\` 目录（下次需重新登录）。
