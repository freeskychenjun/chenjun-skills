// 直接取 pan.cjs 里的真实源码表达式来求值，避免"重打一遍"引入转义偏差
const fs = require('fs');
const P = 'C:/Users/Administrator/.agents/skills/baidu-netdisk/scripts/pan.cjs';
const src = fs.readFileSync(P, 'utf8');
const line = src.split(/\r?\n/).find((l) => l.includes('const list = extFlag'));
if (!line) { console.error('未找到被测代码行'); process.exit(1); }
console.log('被测源码:', line.trim());

// 取出等号右边的表达式，原样求值（不重打、不改写）
const expr = line.slice(line.indexOf('extFlag ?'));
console.log('求值表达式:', expr.trim());

const all = [
  { name: '报告.pdf' }, { name: 'abcpdf' }, { name: 'x.PDF' },
  { name: 'note.pdf.bak' }, { name: '我的pdf文件' }, { name: 'a.doc' },
];
const extFlag = 'pdf';
const list = eval(expr);            // eslint-disable-line no-eval

const got = list.map((f) => f.name).sort();
const want = ['x.PDF', '报告.pdf'].sort();   // 应只留真正以 .pdf 结尾的（大小写不敏感）
console.log('实际结果:', JSON.stringify(list.map((f) => f.name)));
console.log('期望结果:', JSON.stringify(want));
console.log('abcpdf 被正确排除 =', !got.includes('abcpdf'));
console.log('x.PDF 大小写不敏感匹配 =', got.includes('x.PDF'));
console.log('总体通过 =', JSON.stringify(got) === JSON.stringify(want));
process.exit(JSON.stringify(got) === JSON.stringify(want) ? 0 : 1);
