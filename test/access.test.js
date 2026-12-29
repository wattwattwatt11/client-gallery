const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, addPhoto, gallery } = require('./helper');
let s; before(async () => { s = await start(); }); after(() => s.stop());

test('撤销链接后，所有客户请求都没有权限；恢复后可用', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client();
  const o = await addPhoto(s, g.id, 'a.jpg'), r = await addPhoto(s, g.id, 'a.jpg', 'retouched');
  assert.equal((await c.get('/api/g/' + t)).status, 200);
  const all = [['GET', `/api/g/${t}`], ['GET', `/i/${t}/${o}/thumb`], ['GET', `/i/${t}/${o}/full`], ['PUT', `/api/g/${t}/favorites/${o}`], ['DELETE', `/api/g/${t}/favorites/${o}`],
    ['PUT', `/api/g/${t}/revisions/${r}`], ['POST', `/api/g/${t}/submit`], ['POST', `/api/g/${t}/revisions/submit`], ['POST', `/api/g/${t}/view/${o}`], ['POST', `/api/g/${t}/auth`]];
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { action: 'revoke' });
  for (const [m, u] of all) assert.equal((await c.call(m, u, m === 'GET' ? null : {})).status, 410, m + u);
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { action: 'restore' });
  assert.equal((await c.get('/api/g/' + t)).status, 200);
});
test('重新生成链接后旧链接失效，内部编号也不能当链接用', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client();
  const aid = (await s.admin.get('/api/admin/galleries/' + g.id)).json.actors[0].id;
  await s.admin.post(`/api/admin/actors/${aid}/regenerate`);
  assert.equal((await c.get('/api/g/' + t)).status, 404);
  assert.equal((await c.get('/api/g/' + g.id)).status, 404);
  assert.equal((await c.get('/api/g/' + await g.token())).status, 200);
});
test('不能靠猜照片编号看图或下载', async () => {
  const a = await gallery(s), b = await gallery(s), p = await addPhoto(s, a.id, 'x.jpg'), c = s.client();
  assert.equal((await c.get(`/img/${p}/full`)).status, 401);
  assert.equal((await c.get(`/i/${await b.token()}/${p}/web`)).status, 404);
});
test('关闭下载后手动访问地址也拿不到文件；原片和精修分开控制', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client();
  const o = await addPhoto(s, g.id, 'a.jpg'), r = await addPhoto(s, g.id, 'a.jpg', 'retouched');
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_original: 0 });
  assert.equal((await c.get(`/i/${t}/${o}/full`)).status, 403);
  assert.equal((await c.get(`/i/${t}/${r}/full`)).status, 200);
});
test('密码：不返回明文，输错 5 次锁住，别的来源不受影响', async () => {
  const g = await gallery(s, { password: '123456' }), t = await g.token(), c = s.client('2.2.2.2');
  const detail = await s.admin.get('/api/admin/galleries/' + g.id);
  for (const body of [detail.buf, (await s.admin.get('/api/admin/galleries')).buf, (await c.get('/api/g/' + t)).buf]) assert.doesNotMatch(body.toString(), /123456|scrypt|password_hash|locked-/);
  assert.equal((await c.get('/api/g/' + t)).status, 403);
  const tries = await Promise.all(Array.from({ length: 8 }, () => c.post(`/api/g/${t}/auth`, { password: 'bad' })));
  assert.equal(tries.filter((r) => r.status === 401).length, 5);
  assert.equal((await c.post(`/api/g/${t}/auth`, { password: '123456' })).status, 429);
  const d = s.client('3.3.3.3');
  assert.equal((await d.post(`/api/g/${t}/auth`, { password: '123456' })).status, 200);
  assert.equal((await d.get('/api/g/' + t)).status, 200);
  await s.admin.post(`/api/admin/galleries/${g.id}/password`, { password: 'newpass' });
  assert.equal((await d.get('/api/g/' + t)).status, 403, '重设密码后旧登录失效');
});
test('新相册默认 90 天有效；过期后无权限', async () => {
  const g = await gallery(s), row = (await s.admin.get('/api/admin/galleries/' + g.id)).json.gallery;
  const days = (new Date(row.expires_at.replace(' ', 'T') + 'Z') - Date.now()) / 864e5;
  assert.ok(days > 89.9 && days < 90.1);
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(s.dir + '/gallery.db');
  db.exec('PRAGMA busy_timeout = 2000'); db.prepare("UPDATE galleries SET expires_at = datetime('now','-1 minute') WHERE id = ?").run(g.id); db.close();
  assert.equal((await s.client().get('/api/g/' + await g.token())).status, 410);
});
test('亲友只能推荐：不影响主客户选片，不能提交、微调、下载', async () => {
  const g = await gallery(s), t = await g.token(), owner = s.client(), guest = s.client();
  const p = await addPhoto(s, g.id, 'a.jpg'), r = await addPhoto(s, g.id, 'a.jpg', 'retouched');
  await s.admin.post(`/api/admin/galleries/${g.id}/actors`, { name: '妈妈' });
  const gt = (await s.admin.get('/api/admin/galleries/' + g.id)).json.actors.find((a) => a.role === 'guest').token;
  await owner.put(`/api/g/${t}/favorites/${p}`, { note: '修手臂' });
  await guest.put(`/api/g/${gt}/favorites/${p}`, { note: '好看' });
  const seen = (await owner.get('/api/g/' + t)).json;
  assert.deepEqual(seen.suggestions, [{ photo_id: p, note: '好看', name: '妈妈' }]);
  assert.doesNotMatch((await guest.get('/api/g/' + gt)).buf.toString(), /修手臂/);
  await guest.del(`/api/g/${gt}/favorites/${p}`);
  assert.equal((await owner.get('/api/g/' + t)).json.favorites[0].note, '修手臂');
  for (const x of [await guest.post(`/api/g/${gt}/submit`), await guest.put(`/api/g/${gt}/revisions/${r}`), await guest.get(`/i/${gt}/${r}/full`)]) assert.equal(x.status, 403);
  const log = (await s.admin.get(`/api/admin/galleries/${g.id}/stats`)).json.audit;
  assert.ok(log.some((a) => a.actor_name === '妈妈' && a.action === 'unsuggest' && a.filename === 'a.jpg'));
  assert.ok(log.some((a) => a.actor_role === 'owner' && a.action === 'select'));
});
test('重复提交只记一次，提交名单有快照', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(), p = await addPhoto(s, g.id, 'a.jpg');
  await c.put(`/api/g/${t}/favorites/${p}`);
  await Promise.all([1, 2, 3].map(() => c.post(`/api/g/${t}/submit`)));
  const subs = (await s.admin.get(`/api/admin/galleries/${g.id}/stats`)).json.audit.filter((a) => a.action === 'submit');
  assert.equal(subs.length, 1); assert.equal(JSON.parse(subs[0].after)[0].photo_id, p);
});
test('关闭选片后不能选', async () => {
  const g = await gallery(s), t = await g.token(), p = await addPhoto(s, g.id, 'a.jpg');
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_select: 0 });
  assert.equal((await s.client().put(`/api/g/${t}/favorites/${p}`)).status, 403);
});
test('链接预览：有名字和封面，特殊字符不会变成代码；失效的链接什么都不透露', async () => {
  const g = await gallery(s, { title: '<b>"A" & B</b>', password: '8888' }), t = await g.token(), c = s.client();
  const page = async () => (await c.get('/g/' + t, { 'x-forwarded-proto': 'https' })).buf.toString();
  assert.ok(!(await page()).includes('og:image'), '还没有照片就没有图');
  assert.equal((await c.get(`/g/${t}/cover.jpg`)).status, 404);
  const p = await addPhoto(s, g.id, 'a.jpg'), html = await page();
  assert.ok(html.includes('<title>&#60;b&#62;&#34;A&#34; &#38; B&#60;/b&#62;</title>') && !html.includes('<b>"A"'));
  assert.match(html, /<meta name="robots" content="noindex">/);
  const url = /og:image" content="([^"]+)"/.exec(html)[1];
  assert.ok(url.startsWith('https://') && url.includes(`/g/${t}/cover.jpg`));
  // WhatsApp 不会登录，也没有密码
  const img = await c.get(new URL(url).pathname), meta = await require('sharp')(img.buf).metadata();
  assert.equal(img.status, 200); assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630]); assert.ok(img.buf.length < 300e3);
  assert.equal((await c.get(`/i/${t}/${p}/full`)).status, 403, '原图还是要密码');
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { action: 'revoke' });
  const off = await page();
  assert.ok(off.includes('<title>Gallery</title>') && !off.includes('property="og:') && !off.includes('&#38; B'));
  assert.equal((await c.get(`/g/${t}/cover.jpg`)).status, 410);
  assert.ok((await c.get('/g/nope')).buf.toString().includes('<title>Gallery</title>'));
});
