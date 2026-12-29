// 后台英文版：不能漏掉中文，也不能因为换字弄坏代码
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { PAGE, SERVER, page, T } = require('../lib/admin-en.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
const noComments = (s) => s.replace(/^\s*(\/\/|\/\*).*$/gm, '').replace(/([;{},)])\s*\/\/ .*$/gm, '$1');
const zh = read('public/admin.html'), en = page(zh);

test('英文后台没有漏掉的中文', () => {
  const left = noComments(en).split('\n').filter((l) => !l.startsWith('})({"主客户"')).map((l) => l.replace(/>(中文|简体中文)</g, '><')).filter((l) => CJK.test(l));
  assert.deepEqual(left, []);
});
test('两种语言的后台代码都没有语法错误', () => {
  for (const h of [zh, en]) new vm.Script(h.slice(h.lastIndexOf('<script>') + 8, h.lastIndexOf('</script>')));
});
test('对照表没有重复、没用到或带直引号的英文', () => {
  const keys = PAGE.map(([k]) => k);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), []);
  assert.deepEqual(keys.filter((k) => !zh.includes(k)), []);
  assert.deepEqual(PAGE.filter(([k, v]) => !/['"`]/.test(k) && /['"`]/.test(v.replace(/\$\{[^}]*\}/g, ''))).map(([k]) => k), []);
});
test('服务器送给后台的每句话都有英文', () => {
  const server = noComments(read('server.js')), admin = server.slice(0, server.indexOf('function publicGallery'));
  const out = [];
  const grab = (s) => { for (const m of s.matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) out.push((m[1] ?? m[2].replace(/\$\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '7'))); };
  for (const m of admin.matchAll(/error: ([^\n]*)/g)) grab(m[1]);
  for (const f of ['lib/account-routes.js', 'lib/accounts.js']) for (const m of read(f).matchAll(/(?:error: |notices\.add\(|\? )([^\n]*)/g)) grab(m[1]);
  for (const m of admin.matchAll(/return ('[^\n]*)/g)) grab(m[1]);
  for (const m of read('lib/brand.js').matchAll(/error: ([^\n]*)/g)) grab(m[1]);
  for (const m of server.matchAll(/notices\.add\(([^\n]*)/g)) grab(m[1]);
  const flow = read('lib/workflow.js'); grab(flow.slice(flow.indexOf('const todos = '), flow.indexOf('return { selection_state')));
  // 只给客户看的，或拼起来的（完整的样子在下面补上）
  const skip = ['这个链接已经停用，请联系摄影师', '这是示范相册，改动不会保存', '链接无效或已经更换，请向摄影师要新的链接', '亲友链接只能查看和推荐照片，最终选择由主客户决定', '发送失败：', '7最多 7 字', '7：客户写了7', '7 张照片有新的7。', '7：客户7', '共 7 张${noted ? ', " : ''}。"];
  out.push('发送失败：x', '欢迎文字最多 500 字', '拍摄故事最多 5000 字', '共 7 张。', '共 7 张，其中 2 张有备注。');
  for (const m of server.matchAll(/noteNotice\(req, '([^']+)'\)/g)) out.push(`G：客户写了${m[1]}`, `3 张照片有新的${m[1]}。`);
  for (const m of server.matchAll(/replyNotice\(req, '([^']+)'\)/g)) out.push(`G：客户${m[1]}`);
  const list = [...new Set(out)].filter((x) => CJK.test(x) && !skip.includes(x));
  assert.ok(list.length > 60, String(list.length));
  assert.deepEqual(list.filter((x) => CJK.test(T(x))), []);
});
test('带数字和名字的句子', () => {
  assert.equal(T('1 条新备注'), '1 new note'); assert.equal(T('12 条新备注'), '12 new notes');
  assert.equal(T('精修：客户提交了选片'), '精修: client submitted their selection'); // 相册标题不翻译
  assert.equal(T('精修成片 · 20 张'), 'Retouched photos · 20 photos');
  assert.equal(T('妈妈'), '妈妈'); assert.equal(T(undefined), undefined);
  for (const [k, v] of Object.entries(SERVER)) { const vars = (s) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort().join(); assert.equal(vars(v), vars(k), k); }
});
test('相册的五个分页都有内容，待处理的每一种都指得到分页', () => {
  const vars = {}; vm.runInNewContext(['PAGES', 'PAGE_OF', 'PART'].map((k) => `v.${k} = ${new RegExp(`const ${k} = ({.*});`).exec(zh)[1]};`).join('\n'), { v: vars });
  const pages = Object.keys(vars.PAGES);
  assert.deepEqual([...zh.matchAll(/<section data-page="(\w+)">/g)].map((m) => m[1]).sort(), [...pages].sort());
  for (const p of Object.values(vars.PAGE_OF)) assert.ok(pages.includes(p), p);
  for (const p of Object.values(vars.PART)) assert.ok(vars.PAGE_OF[p] || pages.includes(p) || p === 'unlinked', p); // unlinked 在照片页
  // 每个区块只出现一次，搬动时没有漏掉或重复
  for (const id of ['filePanel', 'favPanel', 'revPanel', 'sharePanel', 'galStats', 'settings', 'archGallery', 'delGallery', 'pickCover']) assert.equal(zh.split(`id="${id}"`).length, 2, id);
});
