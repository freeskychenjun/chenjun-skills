// playwright-core 解析器
//
// 技能不自带 node_modules（避免把几十 MB 依赖塞进技能目录）。
// 改为按候选顺序动态解析本机已有的 playwright-core。
//
// 本机实测可用组合：agent-browser 自带的 playwright-core@1.58.2
//   → 期望 chromium revision 1208，对应 %LOCALAPPDATA%\ms-playwright\chromium-1208
// 若报「浏览器未安装」且路径里的 build 号与已装目录不一致，用目录 junction 对齐即可，
// 不要反复跑 install（详见 references/pitfalls.md）。
const fs = require('fs');
const path = require('path');

const candidates = [];

// 1) 标准解析：技能目录/上层若有 node_modules 或全局可解析，优先用它
try { candidates.push(require.resolve('playwright-core')); } catch {}

// 2) agent-browser 自带的 playwright-core（本机既有，优先推荐）
if (process.env.APPDATA) {
  candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'agent-browser', 'node_modules', 'playwright-core'));
  candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'playwright-core'));
}

// 3) 常见全局安装位置
candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node_modules', 'playwright-core'));
if (process.env.ProgramFiles) {
  candidates.push(path.join(process.env.ProgramFiles, 'nodejs', 'node_modules', 'npm', 'node_modules', 'playwright-core'));
}

const found = candidates.find((p) => { try { return !!p && fs.existsSync(p); } catch { return false; } });

if (!found) {
  console.error('[baidu-netdisk] 未找到 playwright-core。任选其一安装后重试：');
  console.error('  npm i -g agent-browser     # 推荐：本机既有方案，自带 playwright-core');
  console.error('  npm i -g playwright-core   # 或用标准包（可能需配套装浏览器）');
  process.exit(20);
}

const pw = require(found);
pw.PW_PATH = found;
module.exports = pw;
