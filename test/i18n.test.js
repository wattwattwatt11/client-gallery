// 每一句客户看得到的中文都要有英文
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path');
const EN = require('../public/gallery-en.js');
const ROOT = path.join(__dirname, '..'), CJK = /[\u4e00-\u9fff]/;
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const noComments = (s) => s.replace(/^\s*\/\/.*$/gm, '').replace(/([;{},)])\s*\/\/ .*$/gm, '$1');
const html = read('public/gallery.html');
const at = html.indexOf('<script>\nconst gid'), script = noComments(html.slice(at)), markup = html.slice(html.indexOf('<body>'), at);
const strings = (s) => [...s.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1]).filter((x) => CJK.test(x));

function keys() {
  const out = new Set(strings(script));
  for (const m of markup.matchAll(/(?:title|aria-label|placeholder)="([^"]*)"/g)) out.add(m[1]);
  for (const m of markup.replace(/<!--.*?-->/gs, '').matchAll(/>([^<]+)</g)) out.add(m[1].trim());
  // 服务器送给客户的句子
  const server = noComments(read('server.js')), client = server.slice(server.indexOf('function publicGallery'));
  const parts = [client, server.slice(server.indexOf('function resolveLink'), server.indexOf('// 每一组照片') > 0 ? server.indexOf('// 每一组照片') : server.indexOf('const canDownload')), read('lib/access.js').match(/function linkProblem[\s\S]*?\n}/)[0]];
  for (const p of parts) for (const m of p.matchAll(/(?:error|message): ([^\n]*)/g)) strings(m[1]).forEach((x) => out.add(x));
  for (const x of ['密码不正确，还可以试 {n} 次', '已更新到第 {n} 版', '客户已确认', '服务器空间暂时不足，请稍后再试或联系摄影师', '精修成片', '调色原片', '精修成片 + 调色原片', '客户选片', '下载链接已过期，请回到相册重新下载', '照片有更新，请回到相册重新下载', '没有下载权限']) out.add(x);
  return [...out].filter((x) => CJK.test(x));
}
test('客户页面的中文都有英文', () => {
  assert.deepEqual(keys().filter((k) => EN[k] === undefined), []);
});
test('没有漏掉、直接写在画面里的中文', () => {
  const rest = script.replace(/'((?:[^'\\\n]|\\.)*)'/g, (m, x) => (CJK.test(x) ? '""' : m));
  const left = rest.split('\n').filter((l) => CJK.test(l) && !l.includes('dt.getFullYear()'));
  assert.deepEqual(left, []);
});
test('英文里的变量和中文一致，而且没有中文', () => {
  for (const [k, v] of Object.entries(EN)) {
    const vars = (s) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort().join();
    assert.equal(vars(v), vars(k), k);
    assert.ok(!CJK.test(v), v); assert.ok(!v.includes('"') || v.includes('='), v);
  }
});
module.exports = { keys };
