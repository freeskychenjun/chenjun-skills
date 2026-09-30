// 复用 agent-browser 自带的 playwright-core（1.58.2），避免额外下载
const PW = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/agent-browser/node_modules/playwright-core';
module.exports = require(PW);
module.exports.PW_PATH = PW;
