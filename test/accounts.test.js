// 注册、登录、资料隔离、空间上限
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { start, addPhoto, mailbox, ROOT } = require('./helper');
let s, box, ips = 10;
const until = async (f) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 30)); } throw new Error('等太久'); };
const decode = (m) => { const [h, ...b] = m.split('\n\n'), body = b.join('\n\n'); return /base64/i.test(h) ? Buffer.from(body, 'base64').toString() : body.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16))); };
const mailTo = async (email, kind) => { const m = await until(() => box.got.findLast((x) => x.includes('To: ' + email) && decode(x).includes(`/${kind}#`))); return new RegExp(`/${kind}#([\\w-]+)`).exec(decode(m))[1]; };
const db = (fn) => { const d = new DatabaseSync(path.join(s.dir, 'gallery.db')); try { return fn(d); } finally { d.close(); } };
const form = (o) => ({ name: 'Studio', password: 'password-1', terms: true, ...o });
async function join(email, more = {}) {
  const c = s.client(`2.2.2.${ips++}`);
  assert.equal((await c.post('/api/account/signup', form({ email, ...more }))).status, 200);
  const r = await c.post('/api/account/verify', { token: await mailTo(email, 'verify'), password: more.password || 'password-1' });
  assert.equal(r.status, 200, r.buf.toString()); return c;
}
before(async () => {
  box = await mailbox(); s = await start({ env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(box.port), SMTP_INSECURE: '1', SMTP_FROM: 'g@example.com', DISK_RESERVE_GB: '0' } });
});
after(async () => { await s.stop(); box.close(); });

test('没开放时：首页照旧进后台、不能注册；开放要先有联系邮箱', async () => {
  const c = s.client();
  assert.equal((await c.get('/')).headers.get('location'), '/admin'); assert.equal((await c.get('/home')).status, 302); assert.equal((await s.admin.get('/home')).status, 200);
  assert.equal((await c.post('/api/account/signup', form({ email: 'a@b.co' }))).status, 403);
  assert.equal((await c.get('/api/platform')).status, 401);
  assert.equal((await s.admin.put('/api/platform', { signup: true })).status, 400);
  assert.equal((await s.admin.put('/api/platform', { site_email: 'hi@example.com', signup: true, site_name: 'Test Site', max_accounts: 50 })).status, 200);
  const home = await c.get('/'); assert.equal(home.status, 200); assert.match(home.buf.toString(), /Test Site/);
});
test('没有发信邮箱就不能开放注册', async () => {
  const x = await start(); try { assert.equal((await x.admin.put('/api/platform', { site_email: 'hi@example.com', signup: true })).status, 400); assert.equal((await x.client().post('/api/account/signup', form({ email: 'a@b.co' }))).status, 403); } finally { await x.stop(); }
});
test('注册：要验证邮箱才能登录；链接只能用一次；密码不对开通不了', async () => {
  const c = s.client('3.3.3.1');
  for (const bad of [{ email: 'x' }, { password: '1234567' }, { name: ' ' }, { terms: false }, { email: 'a@b.co\r\nBcc: z@z.co' }]) assert.equal((await c.post('/api/account/signup', form({ email: 'new@example.com', ...bad }))).status, 400, JSON.stringify(bad));
  assert.equal((await c.post('/api/account/signup', form({ email: 'New@Example.com' }))).status, 200);
  const login = (password) => c.post('/api/admin/login', { email: 'new@example.com', password });
  assert.equal((await login('password-1')).json.code, 'unverified'); assert.equal((await login('nope')).status, 401);
  const token = await mailTo('new@example.com', 'verify');
  assert.equal((await c.post('/api/account/verify', { token, password: 'wrong-one' })).status, 401);
  assert.equal((await c.post('/api/account/verify', { token, password: 'password-1' })).status, 200);
  assert.equal((await c.get('/api/admin/me')).json.email, 'new@example.com');
  assert.equal((await c.post('/api/account/verify', { token, password: 'password-1' })).status, 410);
  assert.equal((await login('password-1')).status, 200);
  assert.ok((await s.admin.get('/api/admin/notifications')).json.list.some((n) => n.type === 'signup'));
  db((d) => { const t = JSON.stringify([d.prepare('SELECT * FROM accounts').all(), d.prepare('SELECT * FROM sessions').all(), d.prepare('SELECT * FROM auth_attempts').all()]); assert.ok(!t.includes('password-1')); assert.ok(!JSON.stringify(d.prepare('SELECT * FROM auth_attempts').all()).includes('example.com')); });
});
test('已经注册的邮箱：画面回答一样，不会改到原本的账号', async () => {
  await join('dup@example.com'); const c = s.client('3.3.3.2');
  assert.deepEqual((await c.post('/api/account/signup', form({ email: 'dup@example.com', password: 'attacker-1' }))).json, { ok: true });
  assert.equal((await c.post('/api/admin/login', { email: 'dup@example.com', password: 'attacker-1' })).status, 401);
  assert.deepEqual((await c.post('/api/account/forgot', { email: 'nobody@example.com' })).json, { ok: true });
});
test('忘记密码：旧密码失效、其他设备登出、链接只能用一次', async () => {
  const old = await join('reset@example.com'), c = s.client('3.3.3.3');
  await c.post('/api/account/forgot', { email: 'reset@example.com' }); const token = await mailTo('reset@example.com', 'reset');
  assert.equal((await c.post('/api/account/verify', { token, password: 'password-1' })).status, 410, '重设链接不能当成验证链接');
  assert.equal((await c.post('/api/account/reset', { token, password: 'short' })).status, 400);
  assert.equal((await c.post('/api/account/reset', { token, password: 'brand-new-1' })).status, 200);
  assert.equal((await c.post('/api/account/reset', { token, password: 'brand-new-2' })).status, 410);
  assert.equal((await old.get('/api/admin/galleries')).status, 401);
  assert.equal((await c.post('/api/admin/login', { email: 'reset@example.com', password: 'password-1' })).status, 401);
  assert.equal((await c.post('/api/admin/login', { email: 'reset@example.com', password: 'brand-new-1' })).status, 200);
  assert.equal((await c.put('/api/admin/account', { current: 'x', password: 'another-pw-1' })).status, 403);
  assert.equal((await c.put('/api/admin/account', { current: 'brand-new-1', password: 'another-pw-1' })).status, 200);
  assert.equal((await c.get('/api/admin/galleries')).status, 200, '改密码的这台设备不用重新登录');
});
test('猜密码、狂注册会被挡', async () => {
  await join('guess@example.com'); const c = s.client('4.4.4.4');
  for (let i = 0; i < 5; i++) await c.post('/api/admin/login', { email: 'guess@example.com', password: 'no' + i });
  assert.equal((await c.post('/api/admin/login', { email: 'guess@example.com', password: 'password-1' })).status, 429);
  const d = s.client('4.4.4.5'), st = [];
  for (let i = 0; i < 7; i++) st.push((await d.post('/api/account/signup', form({ email: `m${i}@example.com` }))).status);
  assert.deepEqual(st.slice(5), [429, 429]);
});
test('旧的 adm cookie 和乱写的 sid 都不能登录', async () => {
  const c = s.client(); assert.equal((await c.get('/api/admin/galleries', { cookie: 'adm=ok; sid=' + 'a'.repeat(43) })).status, 401);
});

test('每一个后台接口：A 摄影师都碰不到 B 的资料', async () => {
  const a = await join('iso-a@example.com', { name: 'A' }), b = await join('iso-b@example.com', { name: 'B' });
  const gid = (await b.post('/api/admin/galleries', { title: 'B-SECRET', password: '4321' })).json.id, trash = (await b.post('/api/admin/galleries', { title: 'B-TRASH' })).json.id;
  await b.del('/api/admin/galleries/' + trash);
  const pid = await addPhoto(s, gid, 'BPHOTO.jpg', 'original', '', b), rid = await addPhoto(s, gid, 'BPHOTO-Edit.jpg', 'retouched', '', b);
  await addPhoto(s, gid, 'BPHOTO-Edit.jpg', 'retouched', '', b);
  const fid = (await b.post(`/api/admin/galleries/${gid}/folders`, { name: 'B-FOLDER' })).json.id; await b.post(`/api/admin/galleries/${gid}/actors`, { name: 'B-GUEST' });
  const B = (await b.get('/api/admin/galleries/' + gid)).json, owner = B.actors.find((x) => x.role === 'owner'), guest = B.actors.find((x) => x.role === 'guest');
  const client = s.client('5.5.5.5'); await client.post(`/api/g/${owner.token}/auth`, { password: '4321' });
  await client.put(`/api/g/${owner.token}/favorites/${pid}`, { note: 'B-NOTE' }); await client.put(`/api/g/${owner.token}/revisions/${rid}`, { note: 'B-TWEAK' }); await client.post(`/api/g/${owner.token}/submit`);
  const vid = (await b.get(`/api/admin/photos/${rid}/versions`)).json.at(-1).id;
  const nid = (await b.get('/api/admin/notifications')).json.list[0].id;

  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'lib/account-routes.js'), 'utf8');
  const routes = [...src.matchAll(/app\.(get|post|put|patch|delete)\('(\/(?:api\/admin|api\/platform|img)[^']*)'/g)].map((m) => [m[1].toUpperCase(), m[2]]);
  assert.ok(routes.length > 45, String(routes.length));
  const snapshot = () => db((d) => JSON.stringify(['galleries', 'photos', 'folders', 'favorites', 'revisions', 'messages', 'gallery_actors', 'deliverables', 'notifications', 'audit'].map((t) => d.prepare(t === 'audit' || t === 'notifications' ? `SELECT * FROM ${t} WHERE gallery_id IN (?, ?)` : t === 'galleries' ? 'SELECT * FROM galleries WHERE id IN (?, ?)' : `SELECT * FROM ${t} WHERE gallery_id IN (?, ?)`).all(gid, trash))) + JSON.stringify(d.prepare("SELECT * FROM settings WHERE key LIKE 'brand:%' OR key LIKE 'notify%'").all().filter((x) => !x.key.endsWith(':' + (d.prepare("SELECT id FROM accounts WHERE email = 'iso-a@example.com'").get().id)))));
  const was = snapshot(), files = fs.readdirSync(path.join(s.dir, 'photos', gid), { recursive: true }).length;
  const ops = { selection: ['lock', 'unlock', 'refuse'], actors: ['regenerate', 'remove'] };
  const body = { name: 'x', ids: [fid, pid], photo_ids: [pid], folder_id: null, photo_id: pid, body: 'x', status: 'updated', action: 'revoke', into: rid, source_id: null, id: nid, on: true, hidden: 1, days: 30, generate: true };
  let tried = 0;
  for (const [m, tpl] of routes) {
    if (/account\/close|logout|login/.test(tpl)) continue;
    for (const op of ops[tpl.split('/')[tpl.includes('/actors/') ? 3 : 5]] || ['x']) for (const actor of tpl.includes(':aid') ? [owner.id, guest.id] : [0]) for (const size of tpl.includes(':size') ? ['thumb', 'web', 'full'] : [0]) for (const g of tpl.includes('/trash/') ? [trash] : [gid]) {
      const url = tpl.replace(':gid', g).replace(':pid', tpl.includes('/versions') || tpl.includes('merge') || tpl.includes('source') || tpl.includes('revisions') ? rid : pid).replace(':fid', fid).replace(':vid', vid).replace(':aid', actor).replace(':op', op).replace(':size', size).replace('/api/platform/accounts/:id', '/api/platform/accounts/1');
      let r;
      if (/\/photos$/.test(url) && m === 'POST') { const fd = new FormData(); fd.append('file', new Blob([fs.readFileSync(path.join(s.dir, 'photos', gid, 'thumb', fs.readdirSync(path.join(s.dir, 'photos', gid, 'thumb'))[0]))]), 'x.jpg'); r = await a.call(m, url, fd); }
      else r = await a.call(m, url + (tpl.endsWith('/search') ? '?q=BPHOTO' : ''), m === 'GET' ? null : { ...body, title: tpl.includes('/trash/') ? 'B-TRASH' : 'A-OWN' });
      tried++;
      if (/:gid|:pid|:fid|:vid|:aid|:id/.test(tpl)) assert.ok([403, 404].includes(r.status) || (m === 'DELETE' && tpl.endsWith(':fid')), `${m} ${url} → ${r.status}`);
      if (tpl.startsWith('/api/platform')) assert.equal(r.status, 403, url);
      assert.ok(!/B-SECRET|B-TRASH|B-FOLDER|B-GUEST|B-NOTE|B-TWEAK|BPHOTO|iso-b@/.test(r.buf.toString()), `${m} ${url} 漏了资料`);
    }
  }
  assert.ok(tried >= routes.length - 3, String(tried)); assert.equal(snapshot(), was, 'B 的资料一个字都没变'); assert.equal(fs.readdirSync(path.join(s.dir, 'photos', gid), { recursive: true }).length, files);
  // 站长也一样看不到摄影师的相册
  assert.equal((await s.admin.get('/api/admin/galleries/' + gid)).status, 404); assert.equal((await s.admin.get(`/img/${pid}/thumb`)).status, 404);
  assert.ok(!(await s.admin.get('/api/admin/galleries')).buf.toString().includes('B-SECRET')); assert.ok(!(await s.admin.get('/api/platform')).buf.toString().includes('B-SECRET'));
  // 别的摄影师拿到客户链接，只是普通访客：要密码、不能用内部编号打开
  assert.equal((await a.get('/api/g/' + owner.token)).status, 403); assert.equal((await a.get('/api/g/' + gid)).status, 404); assert.equal((await b.get('/api/g/' + gid)).status, 200);
  assert.equal((await a.get(`/i/${owner.token}/${rid}/full`)).status, 403);
  // 用自己的相册夹带别人的照片编号
  const mine = (await a.post('/api/admin/galleries', { title: 'mine' })).json.id;
  await a.patch('/api/admin/galleries/' + mine, { cover_photo_id: pid }); assert.equal((await a.get('/api/admin/galleries/' + mine)).json.gallery.cover_photo_id, null);
  await a.post(`/api/admin/galleries/${mine}/photos/move`, { photo_ids: [pid], folder_id: null }); await a.put(`/api/admin/galleries/${mine}/photos/order`, { ids: [rid, pid] }); await a.put(`/api/admin/galleries/${mine}/folders/order`, { ids: [fid] });
  assert.equal(snapshot(), was);
});
test('品牌、Logo、通知各管各的；通知邮件只寄给自己', async () => {
  const a = await join('ba@example.com', { name: 'Studio A' }), b = await join('bb@example.com', { name: 'Studio B' });
  assert.equal((await a.get('/api/admin/brand')).json.name, 'Studio A');
  const logo = (c) => { const fd = new FormData(); fd.append('file', new Blob([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><rect width="50" height="30"/></svg>')]), 'l.svg'); return c.call('POST', '/api/admin/brand/logo', fd); };
  const la = (await logo(a)).json.logo, lb = (await logo(b)).json.logo; assert.notEqual(la, lb);
  await a.del('/api/admin/brand/logo'); assert.equal((await s.client().get(la)).status, 404); assert.equal((await s.client().get(lb)).status, 200, '同一张图，A 删了 B 的还在');
  assert.equal((await a.put('/api/admin/settings', { notify_emails: 'victim@example.com' })).status, 400);
  const g = (await b.post('/api/admin/galleries', { title: 'Notify' })).json.id, t = (await b.get('/api/admin/galleries/' + g)).json.actors[0].token;
  assert.equal((await s.client().get('/api/g/' + t)).json.gallery.brand.name, 'Studio B');
  const p = await addPhoto(s, g, 'n.jpg', 'original', '', b), c = s.client('6.6.6.6'); await c.put(`/api/g/${t}/favorites/${p}`); await c.post(`/api/g/${t}/submit`);
  const m = await until(() => box.got.find((x) => decode(x).includes('/admin#' + g))); assert.match(m, /To: bb@example\.com/); assert.ok(!/ba@|hi@/.test(m));
  assert.equal((await a.get('/api/admin/notifications')).json.unread, 0); assert.equal((await b.get('/api/admin/notifications')).json.unread, 1);
});
test('空间：满了不能再上传，多出来的文件不会留在硬盘；回收站也算', async () => {
  const c = await join('full@example.com'), g = (await c.post('/api/admin/galleries', { title: 'F' })).json.id;
  await addPhoto(s, g, 'a.jpg', 'original', '', c); const me = (await c.get('/api/admin/me')).json; assert.ok(me.used > 0); assert.equal(me.quota, 3e9);
  db((d) => d.prepare("UPDATE accounts SET quota_bytes = ? WHERE email = 'full@example.com'").run(me.used + 100));
  const count = () => fs.readdirSync(path.join(s.dir, 'photos', g), { recursive: true }).length, n = count();
  await assert.rejects(addPhoto(s, g, 'b.jpg', 'original', '', c), /空间已经用完/); assert.equal(count(), n);
  await c.del('/api/admin/galleries/' + g); assert.equal((await c.get('/api/admin/me')).json.used, me.used);
  await c.call('DELETE', '/api/admin/trash/' + g, { title: 'F' }); assert.equal((await c.get('/api/admin/me')).json.used, 0);
});
test('停用和注销：马上登出、客户链接关闭；30 天后清干净，别人的不受影响', async () => {
  const c = await join('bye@example.com'), g = (await c.post('/api/admin/galleries', { title: 'Bye' })).json.id, t = (await c.get('/api/admin/galleries/' + g)).json.actors[0].token; await addPhoto(s, g, 'a.jpg', 'original', '', c);
  const id = (await s.admin.get('/api/platform')).json.accounts.find((x) => x.email === 'bye@example.com').id, v = s.client();
  await s.admin.patch('/api/platform/accounts/' + id, { status: 'suspended' });
  assert.equal((await c.get('/api/admin/galleries')).status, 401); assert.equal((await v.get('/api/g/' + t)).status, 410); assert.equal((await c.post('/api/admin/login', { email: 'bye@example.com', password: 'password-1' })).status, 403);
  await s.admin.patch('/api/platform/accounts/' + id, { status: 'active' }); assert.equal((await v.get('/api/g/' + t)).status, 200);
  await c.post('/api/admin/login', { email: 'bye@example.com', password: 'password-1' });
  assert.equal((await c.post('/api/admin/account/close', { password: 'no' })).status, 403); assert.equal((await c.post('/api/admin/account/close', { password: 'password-1' })).status, 200);
  assert.equal((await v.get('/api/g/' + t)).status, 410); assert.equal((await s.admin.post('/api/admin/account/close', { password: 'test-only' })).status, 400);
  const others = db((d) => { d.prepare("UPDATE accounts SET closed_at = datetime('now', '-31 days') WHERE id = ?").run(id); return d.prepare('SELECT COUNT(*) AS n FROM galleries').get().n; });
  await s.stop(); s = await start({ dir: s.dir, env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(box.port), SMTP_INSECURE: '1', SMTP_FROM: 'g@example.com', DISK_RESERVE_GB: '0' } });
  assert.equal(db((d) => d.prepare('SELECT COUNT(*) AS n FROM galleries').get().n), others - 1); assert.ok(!fs.existsSync(path.join(s.dir, 'photos', g))); assert.equal(db((d) => d.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(id).n), 0);
});
test('示范相册：谁都能看，但改不了；只能指定站长自己、没有密码的相册', async () => {
  const mk = async (c, o) => { const id = (await c.post('/api/admin/galleries', { title: 'Demo', ...o })).json.id; return { id, t: (await c.get('/api/admin/galleries/' + id)).json.actors[0].token }; };
  const o = await mk(s.admin, {}), locked = await mk(s.admin, { password: '1234' }), other = await mk(await join('demo@example.com'), {});
  const p = await addPhoto(s, o.id, 'demo.jpg');
  for (const x of [locked, other]) assert.equal((await s.admin.put('/api/platform', { demo: s.base + '/g/' + x.t })).status, 400);
  assert.equal((await s.admin.put('/api/platform', { demo: s.base + '/g/' + o.t })).status, 200);
  const c = s.client(), home = (await c.get('/')).buf.toString(); assert.ok(home.includes(`/i/${o.t}/${p}/web`)); assert.ok(!home.includes('/samples/')); // 指定了示范相册就不用内建照片
  assert.ok(!home.includes('demo.jpg'));
  assert.equal((await c.put(`/api/g/${o.t}/favorites/${p}`)).status, 403); assert.equal((await c.post(`/api/g/${o.t}/submit`)).status, 403); assert.equal((await c.get('/api/g/' + o.t)).status, 200); assert.equal((await c.post(`/api/g/${o.t}/view/${p}`)).status, 204);
});
test('恶意内容：可选张数、日期只收正确格式；页面不允许执行外来脚本', async () => {
  const x = '<img src=x onerror=alert(1)>', c = await join('xss@example.com', { name: x }), g = (await c.post('/api/admin/galleries', { title: x, select_limit: x, event_date: x })).json.id;
  let d = (await c.get('/api/admin/galleries/' + g)).json.gallery; assert.equal(d.select_limit, 0); assert.equal(d.event_date, '');
  await c.patch('/api/admin/galleries/' + g, { select_limit: x, event_date: x, cover_photo_id: x, title: { a: 1 } }); d = (await c.get('/api/admin/galleries/' + g)).json.gallery; assert.equal(d.select_limit, 0); assert.equal(d.event_date, ''); assert.equal(d.cover_photo_id, null);
  for (const u of ['/admin', '/g/x', '/signup', '/']) { const r = await s.client().get(u), p = r.headers.get('content-security-policy'); assert.match(p, /script-src 'self'/, u); assert.ok(!p.includes('unsafe'), u); assert.ok(!/ on(click|load|error)=/.test(r.buf.toString()), u); }
  for (const bad of ['notanimage', '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>']) { const fd = new FormData(); fd.append('file', new Blob([bad]), 'x.jpg'); assert.equal((await c.call('POST', `/api/admin/galleries/${g}/photos?set=original`, fd)).status, 400); }
});
test('公开页面中英文都齐，注册表单的错误都有英文', async () => {
  const site = fs.readFileSync(path.join(ROOT, 'public/site.js'), 'utf8'), routes = fs.readFileSync(path.join(ROOT, 'lib/account-routes.js'), 'utf8');
  const part = routes.slice(routes.indexOf('// ---------- 注册'), routes.indexOf('// ---------- 我的账号'));
  for (const m of [...part.matchAll(/error: '([^']+)'/g)]) assert.ok(site.includes(`'${m[1]}':`), m[1]);
  for (const u of ['/', '/signup', '/verify', '/forgot', '/reset', '/terms', '/privacy']) {
    const r = await s.client().get(u + '?lang=en'); assert.equal(r.status, 200, u); assert.ok(!/[\u4e00-\u9fff]/.test(r.buf.toString().replace('>中文<', '><')), u);
    assert.match((await s.client().get(u, { 'accept-language': 'zh-CN,zh' })).buf.toString(), /<html lang="zh-CN">/);
  }
});

test('没有示范相册时，首页用内建照片：每张都打得开、都用到、都写了出处', () => {
  const site = require('../lib/site.js'), dir = path.join(__dirname, '../public/samples'), credits = fs.readFileSync(path.join(dir, 'CREDITS.txt'), 'utf8');
  const render = (lang, photos = []) => site.render('home', { lang, open: true, seats: 5, quota_gb: 5, site_name: 'X', photos, demo: photos.length ? 'tok' : '', path: '/' });
  const imgs = (html) => (html.match(/<img /g) || []).length;
  for (const lang of ['zh', 'en']) {
    const html = render(lang), used = [...html.matchAll(/src="\/samples\/(\w+\.webp)\?v=[0-9a-f]{8}"/g)].map((m) => m[1]);
    assert.equal(used.length, imgs(html)); // 没有别处来的图
    assert.deepEqual([...new Set(used)].sort(), fs.readdirSync(dir).filter((x) => x.endsWith('.webp')).sort());
    for (const f of new Set(used)) assert.ok(credits.includes(f), f);
    for (const [, id] of html.matchAll(/href="#([\w-]+)"/g)) assert.ok(html.includes(`id="${id}"`), id); // 图标和页内链接都指得到
    assert.equal(html.match(/<h1>/g).length, 1); assert.equal(html.match(/name="look"/g).length, 3);
    assert.ok(!/[，。、；！？][\u4e00-\u9fffA-Za-z&]/.test(html.split('<main>')[1].split('</main>')[0])); // Safari 要靠标点后面的 <wbr> 才会在对的地方换行
  }
  // 站长指定的相册不管几张都排得出来，不会混进内建照片
  for (const [n, wide] of [[1, 960], [5, 960], [18, 960], [4, 2400], [3, 500]]) {
    const html = render('zh', Array.from({ length: n }, (_, i) => ({ src: `/i/tok/${i}/`, v: 'a', w: i % 3 ? wide : 640, h: i % 3 ? 640 : 960 })));
    const rows = html.split('class="mac"')[1].split('class="base"')[0].split('class="rows"').slice(1).map((x) => [...x.matchAll(/--r:([\d.]+)/g)].reduce((a, m) => a + +m[1], 0));
    assert.equal(rows.length, 3); assert.ok(rows.every((x) => x > 3.4), rows.join()); // 笔记本里每一行都排满，最后一行不会剩一张特别大的
    assert.equal((html.match(/src="\/i\/tok\/\d+\/(thumb|web)\?v=a"/g) || []).length, imgs(html)); assert.ok(!html.includes('/samples/')); assert.ok(html.includes('href="/g/tok"'));
  }
});
