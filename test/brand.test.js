const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path');
const sharp = require('sharp');
const { start, addPhoto, gallery } = require('./helper');
const { contrast } = require('../lib/brand');
let s; test.before(async () => { s = await start(); }); test.after(() => s.stop());
const logo = (buf, name) => { const fd = new FormData(); fd.append('file', new Blob([buf]), name); return s.admin.call('POST', '/api/admin/brand/logo', fd); };

test('没有设置品牌时，外观和以前一样', async () => {
  const g = await gallery(s), d = (await s.client().get('/api/g/' + await g.token())).json.gallery;
  assert.deepEqual(Object.keys(d.look.vars), ['--serif']); assert.match(d.look.vars['--serif'], /Cormorant/); assert.equal(d.look.font_css, null);
  assert.equal(d.lang, 'zh'); assert.equal(d.brand.name, '');
});
test('品牌资料：只有后台能改，坏的网址和太深的背景会被挡下', async () => {
  const c = s.client();
  assert.equal((await c.put('/api/admin/brand', { name: 'x' })).status, 401);
  for (const bad of [{ website: 'javascript:alert(1)' }, { chat: 'data:text/html,x' }, { accent: 'red;}' }, { bg: '#333333' }, { theme: 'constructor' }, { font: '__proto__' }, { email: 'a"b@c.d' }, { name: 'x'.repeat(61) }]) assert.equal((await s.admin.put('/api/admin/brand', bad)).status, 400, JSON.stringify(bad));
  const r = await s.admin.put('/api/admin/brand', { name: 'Studio', chat: 'wa.me/60123', accent: '#F2D16B', theme: 'modern', lang: 'en', usage_zh: '请标注', logo: '/etc/passwd' });
  assert.equal(r.status, 200); assert.equal(r.json.chat, 'https://wa.me/60123'); assert.equal(r.json.logo, '');
  const g = await gallery(s), d = (await c.get('/api/g/' + await g.token())).json.gallery;
  assert.equal(d.lang, 'en'); assert.equal(d.look.vars['--bg'], '#ffffff'); assert.match(d.look.font_css, /Jost/);
  assert.equal(d.look.vars['--fill-on'], '#111111'); assert.ok(contrast('#f2d16b', '#111111') > 4.5);
  assert.equal(d.brand.usage, '请标注');
  // 相册自己挑主题
  await s.admin.patch('/api/admin/galleries/' + g.id, { theme: 'editorial', lang: 'zh', welcome: '欢迎', story: '故事' });
  const e = (await c.get('/api/g/' + await g.token())).json.gallery;
  assert.equal(e.look.vars['--bg'], '#f4efe6'); assert.equal(e.lang, 'zh'); assert.equal(e.welcome, '欢迎');
  assert.equal((await s.admin.patch('/api/admin/galleries/' + g.id, { lang: 'fr' })).status, 400);
  assert.equal((await s.admin.patch('/api/admin/galleries/' + g.id, { welcome: 'x'.repeat(501) })).status, 400);
});
test('Logo：转成 PNG、旧的会清掉、不是图片会拒绝', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><circle cx="100" cy="40" r="30"/></svg>');
  const a = await logo(svg, 'l.svg'); assert.equal(a.status, 200, a.buf); assert.equal(a.json.logo_alpha, true);
  const img = await s.client().get(a.json.logo); assert.equal(img.status, 200); assert.equal((await sharp(img.buf).metadata()).format, 'png');
  const b = await logo(await sharp({ create: { width: 90, height: 40, channels: 3, background: '#123456' } }).jpeg().toBuffer(), 'l.jpg');
  assert.equal(b.json.logo_alpha, false); assert.equal((await s.client().get(a.json.logo)).status, 404);
  assert.equal(fs.readdirSync(path.join(s.dir, 'brand')).length, 1);
  assert.equal((await logo(Buffer.from('hello'), 'x.png')).status, 400);
  assert.equal((await s.client().get('/brand/..%2Fsecret')).status, 404);
  assert.equal((await s.admin.del('/api/admin/brand/logo')).json.logo, ''); assert.equal(fs.readdirSync(path.join(s.dir, 'brand')).length, 0);
});
test('过期的链接还看得到联系方式，乱猜的链接看不到', async () => {
  const g = await gallery(s), t = await g.token();
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { op: 'revoke', action: 'revoke' });
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(path.join(s.dir, 'gallery.db')); db.prepare("UPDATE galleries SET expires_at = '2020-01-01 00:00:00' WHERE id = ?").run(g.id); db.close();
  const r = await s.client().get('/api/g/' + t); assert.equal(r.status, 410); assert.equal(r.json.brand.name, 'Studio'); assert.equal(r.json.title, undefined);
  assert.equal((await s.client().get('/api/g/nope')).json.brand, undefined);
});
test('跨相册搜索：文件名、文件夹、备注；不含回收站；特殊字符照字面找', async () => {
  const a = await gallery(s, { title: 'A' }), b = await gallery(s, { title: 'B' });
  const p = await addPhoto(s, a.id, 'DSC_100%.jpg'); await addPhoto(s, b.id, 'DSC_1001.jpg');
  await s.client().put(`/api/g/${await a.token()}/favorites/${p}`, { note: '手臂修细' });
  const find = async (t) => (await s.admin.get('/api/admin/search?q=' + encodeURIComponent(t))).json.list.map((x) => x.filename).sort();
  assert.deepEqual(await find('dsc_100'), ['DSC_100%.jpg', 'DSC_1001.jpg']);
  assert.deepEqual(await find('100%'), ['DSC_100%.jpg']); assert.deepEqual(await find('手臂'), ['DSC_100%.jpg']); assert.deepEqual(await find('dsc 手臂'), ['DSC_100%.jpg']);
  assert.deepEqual(await find('D'), []);
  await s.admin.del('/api/admin/galleries/' + a.id); assert.deepEqual(await find('dsc_100'), ['DSC_1001.jpg']);
  assert.equal((await s.client().get('/api/admin/search?q=dsc')).status, 401);
});
test('英文相册的 ZIP 用英文名字', async () => {
  const g = await gallery(s, { title: 'Jason', lang: 'en' }), t = await g.token(), c = s.client(); await addPhoto(s, g.id, 'a.jpg');
  let j = (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json;
  for (let i = 0; i < 100 && j.status === 'preparing'; i++) { await new Promise((r) => setTimeout(r, 50)); j = (await c.get(`/api/g/${t}/downloads/${j.id}`)).json; }
  const z = await c.get(`/api/g/${t}/downloads/${j.id}/0`); assert.match(z.headers.get('content-disposition'), /Jason - Originals\.zip/); assert.ok(z.buf.includes('02_Originals/a.jpg'));
});
test('后台的实时预览：四种主题的外观先给齐，和真的换过去一样；客户拿不到', async () => {
  await s.admin.put('/api/admin/brand', { theme: 'modern', accent: '#8a5a14' });
  const g = await gallery(s), mine = async () => (await s.admin.get('/api/g/' + g.id)).json.gallery;
  const { looks } = await mine();
  assert.deepEqual(Object.keys(looks), ['auto', 'classic', 'modern', 'editorial']);
  for (const theme of Object.keys(looks)) {
    await s.admin.patch('/api/admin/galleries/' + g.id, { theme });
    assert.deepEqual((await mine()).look, looks[theme], theme);
  }
  assert.equal((await s.client().get('/api/g/' + await g.token())).json.gallery.looks, undefined);
  // 在后台预览不算客户来看过
  await s.admin.get('/g/' + g.id); await mine();
  const seen = (await s.admin.get(`/api/admin/galleries/${g.id}/stats`)).json;
  assert.equal(JSON.stringify(seen).match(/"visits":(\d+)/)?.[1], '1', '只有上面那位客户');
});
test('后台每个设计选项，实时预览都会跟着变', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), admin = read('admin.html'), page = read('gallery.html');
  const fields = [...admin.matchAll(/data-field="(\w+)"/g)].map((m) => m[1]).filter((f) => f !== 'lang'); // 语言是整页重新载入
  const sent = /const look = \(\) => .*?\[(.*?)\]/.exec(admin)[1], redraw = page.slice(page.indexOf('function restyle'), page.indexOf('function render()'));
  assert.ok(fields.length >= 5);
  for (const f of [...fields, 'cover_focus']) { assert.ok(sent.includes(`'${f}'`), '后台没有送 ' + f); assert.ok(redraw.includes(`'${f}'`), '客户页面没有重画 ' + f); }
});
