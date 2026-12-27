# chenjun-skills

陈鋆的 AI agent skill 合集（Claude Code / DSH / pi 等通用 `.agents/skills` 结构）。

## Skills

| Skill | 功能 |
|-------|------|
| [wps-office-cooperate](wps-office-cooperate/) | 在 WPS 里实时协作修改 Word / Excel / PowerPoint：COM 驱动活文档、修订与批注、锚点校验、快照回滚、页面/幻灯片渲染核对 |
| [single-html-report](single-html-report/) | 把成果做成一个零外链、离线可用、手机友好的单文件 HTML：AI skill + 组装/自检/浏览器验证脚本 |
| [cad-cooperate](cad-cooperate/) | 在中望CAD / AutoCAD / 浩辰CAD 已打开的图纸里实时读写：COM 晚绑定 + 常驻 daemon + 锚点校验回滚，15 条正交命令 |
| [baidu-netdisk](baidu-netdisk/) | 通过持久化的浏览器会话操作百度网盘（pan.baidu.com）：浏览/搜索、下载、上传、创建分享链接（含提取码），每类动作都带独立于界面的验证 |

## 安装

```bash
git clone https://github.com/freeskychenjun/chenjun-skills.git
# 把需要的 skill 目录复制到（或 junction 到）你的技能目录：
#   Claude Code / DSH / pi:  ~/.agents/skills/<skill-name>
```

各 skill 的环境要求与用法见各自目录下的 `SKILL.md`；各 skill 目录内自带的 `publish.ps1` 可一键发布到本机 `~/.agents/skills/<skill-name>`。

## 仓库约定

- 每个 skill 一个顶层目录，目录名即 skill 名。
- `wps-office-cooperate`、`single-html-report`、`cad-cooperate`、`baidu-netdisk` 以 git subtree 迁入（保留完整历史），今后在本仓库统一维护。
