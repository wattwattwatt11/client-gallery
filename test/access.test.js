const { test, before, after } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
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
test('密码：不返回明文；客户打错很多次也不会被锁，只挡机器乱猜', async () => {
  const g = await gallery(s, { password: '123456' }), t = await g.token(), c = s.client('2.2.2.2');
  const go = (who, password) => who.post(`/api/g/${t}/auth`, { password });
  const detail = await s.admin.get('/api/admin/galleries/' + g.id);
  for (const body of [detail.buf, (await s.admin.get('/api/admin/galleries')).buf, (await c.get('/api/g/' + t)).buf]) assert.doesNotMatch(body.toString(), /123456|scrypt|password_hash|locked-/);
  assert.equal((await c.get('/api/g/' + t)).status, 403);
  // 连错 20 次，每次都是同一句话，不倒数；接着打对就能进去
  const wrong = await Promise.all(Array.from({ length: 20 }, () => go(c, 'bad')));
  assert.deepEqual([...new Set(wrong.map((r) => r.status + r.json.error))], ['401密码不正确，请再试一次']);
  assert.equal((await go(c, '123456')).status, 200);
  assert.equal((await c.get('/api/g/' + t)).status, 200);
  // 机器：同一来源一分钟内只核对 30 次；别人照常进得去；一分钟后就恢复
  const bot = s.client('4.4.4.4'), many = (await Promise.all(Array.from({ length: 45 }, (_, n) => go(bot, 'bot' + n)))).map((r) => r.status);
  assert.deepEqual([many.filter((x) => x === 401).length, many.filter((x) => x === 429).length], [30, 15]);
  const d = s.client('3.3.3.3');
  assert.equal((await go(d, '123456')).status, 200);
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(s.dir + '/gallery.db'); db.exec('PRAGMA busy_timeout = 2000');
  db.prepare("UPDATE auth_attempts SET created_at = datetime('now', '-61 seconds') WHERE scope = ?").run('g:' + g.id);
  assert.equal((await go(bot, '123456')).status, 200, '过了一分钟就能再试');
  // 有人乱猜时，操作记录每种最多 5 笔
  const n = (a) => db.prepare('SELECT COUNT(*) AS n FROM audit WHERE gallery_id = ? AND action = ?').get(g.id, a).n;
  assert.deepEqual([n('auth_fail'), n('auth_blocked')], [5, 5]); db.close();
  await s.admin.post(`/api/admin/galleries/${g.id}/password`, { password: 'newpass' });
  assert.equal((await d.get('/api/g/' + t)).status, 403, '重设密码后旧登录失效');
});
test('密码页：打的字看不到，有小眼睛可以看', () => {
  const page = fs.readFileSync(path.join(__dirname, '../public/gallery.html'), 'utf8');
  assert.match(page, /<input type="password" id="pwInput"/);
  assert.match(page, /<button type="button" id="pwEye" aria-label="显示密码"/);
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
test('摄影师可以在后台查看相册密码；数据库里没有明文，别人看不到，重设后只显示新的', async () => {
  const { DatabaseSync } = require('node:sqlite'), sql = (q, ...a) => { const db = new DatabaseSync(s.dir + '/gallery.db'); db.exec('PRAGMA busy_timeout = 2000'); const r = db.prepare(q).all(...a); db.close(); return r; };
  const g = await gallery(s, { password: 'Rose-8264' }), url = `/api/admin/galleries/${g.id}/password`, t = await g.token(), see = async () => (await s.admin.get(url)).json.password;
  assert.equal(await see(), 'Rose-8264');
  assert.equal((await s.client().get(url)).status, 401);
  assert.doesNotMatch(JSON.stringify(sql('SELECT * FROM galleries WHERE id = ?', g.id)), /Rose-8264/);
  for (const u of ['/api/admin/galleries', '/api/admin/galleries/' + g.id]) assert.doesNotMatch((await s.admin.get(u)).buf.toString(), /password_enc|Rose-8264/);
  // 以前设的只有哈希：看不到，客户输对之后才有；输错不会存
  sql("UPDATE galleries SET password_enc = '' WHERE id = ?", g.id); assert.equal(await see(), null);
  const c = s.client('5.5.5.5'); await c.post(`/api/g/${t}/auth`, { password: 'wrong' }); assert.equal(await see(), null);
  assert.equal((await c.post(`/api/g/${t}/auth`, { password: 'Rose-8264' })).status, 200); assert.equal(await see(), 'Rose-8264');
  // 哈希换了、加密的那份没换（例如退回旧版本时重设过）：不显示过时的密码
  const [{ password_enc: old }] = sql('SELECT password_enc FROM galleries WHERE id = ?', g.id);
  await s.admin.post(url, { password: 'newpass' }); assert.equal(await see(), 'newpass');
  sql('UPDATE galleries SET password_enc = ? WHERE id = ?', old, g.id); assert.equal(await see(), null);
  await s.admin.post(url, { password: '' }); assert.equal(await see(), null);
  assert.equal(sql('SELECT password_enc FROM galleries WHERE id = ?', g.id)[0].password_enc, '');
});
test('批量删除：只删这个相册里选中的，文件和历史版本一起清掉，封面会换', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const a = await gallery(s), b = await gallery(s), other = await addPhoto(s, b.id, 'x.jpg'), ids = [];
  for (const n of ['1.jpg', '2.jpg', '3.jpg']) ids.push(await addPhoto(s, a.id, n));
  await addPhoto(s, a.id, '1.jpg'); // 第 1 张有历史版本
  const t = await a.token(), c = s.client(), url = `/api/admin/galleries/${a.id}/photos/delete`, count = () => ['full', 'web', 'thumb'].map((d) => fs.readdirSync(path.join(s.dir, 'photos', a.id, d)).length).join();
  await s.admin.patch('/api/admin/galleries/' + a.id, { cover_photo_id: ids[0] }); await c.put(`/api/g/${t}/favorites/${ids[0]}`);
  assert.equal((await c.post(url, { photo_ids: ids })).status, 401);
  const r = await s.admin.post(url, { photo_ids: [ids[0], ids[0], String(ids[1]), other, 99999, 'x'] });
  assert.deepEqual([r.status, r.json.deleted], [200, 2]);
  const d = (await s.admin.get('/api/admin/galleries/' + a.id)).json;
  assert.deepEqual([d.photos.map((p) => p.id), d.favorites.length, d.gallery.cover_photo_id], [[ids[2]], 0, null]);
  assert.equal(count(), '1,1,1', '只剩第 3 张的文件');
  assert.equal((await s.admin.get('/api/admin/galleries/' + b.id)).json.photos.length, 1, '别的相册不受影响');
  assert.equal((await s.admin.post(url, { photo_ids: [ids[0]] })).status, 400); assert.equal((await s.admin.post(url, {})).status, 400);
});
