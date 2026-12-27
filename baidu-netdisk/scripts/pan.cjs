'use strict';

// 兼容入口：旧命令名保留，实际参数预检、确认绑定、边界校验与结果渲染在 lib/pan-cli.cjs；
// 网络/浏览器/真实文件系统边界由 lib/pan-service.cjs 与 lib/pan-core.cjs 负责。
// 不执行真实网盘命令的测试可以直接 require 本文件并注入 runCli 依赖。
const { runCli } = require('./lib/pan-cli.cjs');

module.exports = { runCli };

if (require.main === module) {
  runCli(process.argv.slice(2)).then(({ exitCode }) => {
    process.exitCode = exitCode;
  }).catch((error) => {
    // runCli 已脱敏其运行时错误；此处仅保留异常类型，防止堆栈把请求参数/敏感值打到日志。
    process.stderr.write(`百度网盘 CLI 初始化失败（${error && error.name ? error.name : 'Error'}）。\n`);
    process.exitCode = 6;
  });
}
