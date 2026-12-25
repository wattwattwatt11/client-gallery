const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { start, addPhoto, gallery } = require('./helper');
const { match } = require('../lib/versions');
let s; before(async () => { s = await start(); }); after(() => s.stop());
const detail = async (id) => (await s.admin.get('/api/admin/galleries/' + id)).json;
const card = async (id) => (await s.admin.get('/api/admin/galleries')).json.find((g) => g.id === id);
const todo = async (id) => (await card(id)).todos.map((t) => t.type);
const sql = (text, ...a) => { const db = new DatabaseSync(s.dir + '/gallery.db'); db.exec('PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON'); const r = db.prepare(text).run(...a); db.close(); return r; };
async function setup(names = ['DSC1.jpg', 'DSC2.jpg', 'DSC3.jpg'], opts) {
  const g = await gallery(s, opts), t = await g.token(), c = s.client(), o = [];
  for (const n of names) o.push(await addPhoto(s, g.id, n));
  return { ...g, t, c, o, base: '/api/g/' + t, adm: '/api/admin/galleries/' + g.id };
}

test('按文件名找原片：后缀、编号认得出，不确定就不猜', () => {
  const list = ['DSC10.jpg', 'DSC101.jpg', 'DSC101-2.jpg', 'IMG_5-调色.jpg', 'A.jpg', 'A.png'].map((filename, id) => ({ id, filename }));
  const m = (f) => match(f, list)?.filename ?? null;
  assert.equal(m('DSC101.jpg'), 'DSC101.jpg'); assert.equal(m('dsc101-Edit-Edit.tif'), 'DSC101.jpg'); assert.equal(m('DSC101-2-Edit.jpg'), 'DSC101-2.jpg');
  assert.equal(m('DSC10-Enhanced-NR (1).jpg'), 'DSC10.jpg'); assert.equal(m('IMG_5-Edit.jpg'), 'IMG_5-调色.jpg'); assert.equal(m('DSC101精修.jpg'), 'DSC101.jpg');
  assert.equal(m('DSC1011.jpg'), null); assert.equal(m('A-Edit.jpg'), null); assert.equal(m('final.jpg'), null);
});

test('替换留下历史版本；一样的文件不算更新；可以用回旧版', async () => {
  const x = await setup(['DSC1.jpg']), full = path.join(s.dir, 'photos', x.id, 'full');
  const r = await addPhoto(s, x.id, 'DSC1-Edit.jpg', 'retouched');
  const first = (await x.c.get(`/i/${x.t}/${r}/full`)).buf;
  assert.equal(await addPhoto(s, x.id, 'DSC1-Edit.jpg', 'retouched'), r, '编号不变');
  let v = (await s.admin.get(`/api/admin/photos/${r}/versions`)).json;
  assert.deepEqual(v.map((i) => [i.version, i.current]), [[2, true], [1, false]]);
  assert.equal(fs.readdirSync(full).length, 3);
  assert.deepEqual((await s.admin.get(`/img/v/${v[1].id}/full`)).buf, first);
  assert.equal((await x.c.get(`/img/v/${v[1].id}/full`)).status, 401);
  const same = new FormData(); same.append('file', new Blob([(await x.c.get(`/i/${x.t}/${r}/full`)).buf]), 'DSC1-Edit.jpg');
  assert.equal((await s.admin.call('POST', `${x.adm}/photos?set=retouched`, same)).json.unchanged, true);
  assert.equal((await s.admin.post(`/api/admin/photos/${r}/versions/${v[1].id}/use`)).json.version, 3);
  assert.deepEqual((await x.c.get(`/i/${x.t}/${r}/full`)).buf, first);
  await s.admin.del('/api/admin/photos/' + r);
  assert.equal(fs.readdirSync(full).length, 1, '删照片时所有版本的文件一起删');
});

test('配不到原片的进「待关联」，可以改正；换文件名也能当新版本；重复的成片可以合并', async () => {
  const x = await setup();
  const a = await addPhoto(s, x.id, 'DSC1-Edit.jpg', 'retouched'), b = await addPhoto(s, x.id, 'final.jpg', 'retouched');
  const src = async (id) => (await detail(x.id)).photos.find((p) => p.id === id);
  assert.equal((await src(a)).source_photo_id, x.o[0]);
  assert.ok((await todo(x.id)).includes('unlinked'));
  assert.equal((await s.admin.put(`/api/admin/photos/${b}/source`, { source_id: a })).status, 400);
  await s.admin.put(`/api/admin/photos/${b}/source`, { source_id: x.o[1] });
  assert.ok(!(await todo(x.id)).includes('unlinked')); assert.equal((await src(b)).source_state, 'manual');
  assert.equal(await addPhoto(s, x.id, 'totally-new.jpg', 'retouched', '&replace=' + b), b);
  assert.equal((await src(b)).filename, 'totally-new.jpg'); assert.equal((await src(b)).source_photo_id, x.o[1]);
  const d = await addPhoto(s, x.id, 'DSC1-Edit-Edit.jpg', 'retouched');
  await s.admin.post(`/api/admin/photos/${d}/merge`, { into: a });
  assert.equal(await src(d), undefined); assert.equal((await src(a)).version, 2);
  assert.equal((await x.c.get(`/i/${x.t}/${a}/full`)).status, 200);
  // 别的相册的照片不能拿来用
  const y = await setup(['Z.jpg']);
  assert.equal((await s.admin.put(`/api/admin/photos/${a}/source`, { source_id: y.o[0] })).status, 400);
});

test('选片：提交存快照，申请修改后解锁，第二轮留下差异，旧快照不变', async () => {
  const x = await setup();
  await x.c.put(`${x.base}/favorites/${x.o[0]}`, { note: '修手臂' }); await x.c.put(`${x.base}/favorites/${x.o[1]}`);
  assert.equal((await card(x.id)).selection_state, 'open');
  assert.equal((await x.c.post(x.base + '/change-request')).status, 409);
  assert.equal((await x.c.post(x.base + '/submit', { count: 5 })).status, 409, '张数对不上不能提交');
  assert.equal((await x.c.post(x.base + '/submit', { count: 2 })).status, 200);
  assert.equal((await card(x.id)).selection_state, 'submitted'); assert.deepEqual(await todo(x.id), ['submit', 'note']);
  await x.c.post(x.base + '/change-request', { note: '想换一张' }); await x.c.post(x.base + '/change-request', { note: '再按一次' });
  assert.equal((await todo(x.id))[0], 'change');
  assert.equal((await s.admin.get('/api/admin/notifications')).json.list.filter((n) => n.gallery_id === x.id && n.type === 'change_request').length, 1);
  await s.admin.post(x.adm + '/selection/unlock');
  assert.equal((await card(x.id)).selection_state, 'reopened');
  await x.c.del(`${x.base}/favorites/${x.o[1]}`); await x.c.put(`${x.base}/favorites/${x.o[2]}`); await x.c.post(x.base + '/submit');
  const [two, one] = (await detail(x.id)).rounds;
  assert.deepEqual([two.number, two.added, two.removed], [2, ['DSC3.jpg'], ['DSC2.jpg']]);
  assert.deepEqual(one.items.map((i) => [i.filename, i.note]), [['DSC1.jpg', '修手臂'], ['DSC2.jpg', '']]); assert.ok(one.closed_at);
  await s.admin.post(x.adm + '/selection/lock');
  const g = await card(x.id);
  assert.equal(g.selection_state, 'locked'); assert.equal(g.retouch_state, 'working'); assert.deepEqual(g.todos, []);
  assert.equal((await x.c.post(x.base + '/change-request')).status, 409);
});

test('备选 / 排除不算进提交，备注换来换去不会丢，也受张数上限限制', async () => {
  const x = await setup(undefined, { select_limit: 1 }), mark = (p, m) => x.c.put(`${x.base}/marks/${p}`, { mark: m });
  await x.c.put(`${x.base}/favorites/${x.o[0]}`, { note: '留着' });
  assert.equal((await mark(x.o[1], 'yes')).status, 409);
  await mark(x.o[0], 'maybe'); await mark(x.o[1], 'yes'); await mark(x.o[2], 'no');
  const d = (await x.c.get(x.base)).json;
  assert.deepEqual(d.favorites.map((f) => f.photo_id), [x.o[1]]); assert.equal(d.marks.length, 2);
  await x.c.post(x.base + '/submit');
  assert.deepEqual((await detail(x.id)).rounds[0].items.map((i) => i.photo_id), [x.o[1]]);
  assert.equal((await mark(x.o[2], null)).status, 409);
  await s.admin.post(x.adm + '/selection/unlock'); await mark(x.o[1], null);
  assert.equal((await mark(x.o[0], 'yes')).json.note, '留着');
});

test('微调闭环：提交 → 处理中 → 上传新版 → 待确认 → 不满意再调 → 满意', async () => {
  const x = await setup(['DSC1.jpg', 'DSC2.jpg']), r = [];
  for (const n of ['DSC1.jpg', 'DSC2.jpg']) r.push(await addPhoto(s, x.id, n, 'retouched'));
  const rev = async (id) => (await x.c.get(x.base)).json.revisions.find((i) => i.photo_id === id);
  await x.c.put(`${x.base}/revisions/${r[0]}`, { note: '脸亮一点', again: true }); await x.c.put(`${x.base}/revisions/${r[1]}`, { note: '去路人', again: true });
  assert.equal((await card(x.id)).tweak_state, 'marking');
  await x.c.post(x.base + '/revisions/submit', { count: 2 });
  assert.equal((await card(x.id)).tweak_state, 'submitted');
  assert.equal((await s.admin.post(`${x.adm}/revisions/${r[1]}`, { status: 'declined' })).status, 400, '无法处理要写原因');
  await s.admin.post(`${x.adm}/revisions/${r[1]}`, { status: 'working', body: '是左边那位吗？' });
  assert.equal((await rev(r[1])).status, 'working'); assert.equal((await card(x.id)).tweak_state, 'working');
  assert.equal((await x.c.post(x.base + '/messages', { photo_id: r[1], body: '对，左边' })).status, 200);
  assert.ok((await todo(x.id)).includes('note'));
  await addPhoto(s, x.id, 'DSC1.jpg', 'retouched');
  assert.equal((await rev(r[0])).status, 'updated');
  // 另一张还在处理时就可以先回应这张
  assert.equal((await x.c.post(`${x.base}/revisions/${r[0]}/again`, {})).status, 400);
  await x.c.post(`${x.base}/revisions/${r[0]}/again`, { body: '太亮了' });
  assert.equal((await rev(r[0])).status, 'open'); assert.equal((await detail(x.id)).revisions.find((i) => i.photo_id === r[0]).version, 2);
  await addPhoto(s, x.id, 'DSC1.jpg', 'retouched'); await s.admin.post(`${x.adm}/revisions/${r[1]}`, { status: 'declined', body: '路人挡到手，修掉会很假' });
  let g = await card(x.id); assert.equal(g.tweak_state, 'confirm'); assert.equal(g.revision_submitted_at, null);
  await x.c.post(`${x.base}/revisions/${r[0]}/confirm`); await x.c.post(`${x.base}/revisions/${r[1]}/confirm`); await x.c.post(`${x.base}/revisions/${r[1]}/confirm`);
  g = await card(x.id); assert.equal(g.tweak_state, 'done');
  assert.equal((await s.admin.get('/api/admin/notifications')).json.list.filter((n) => n.gallery_id === x.id && n.type === 'tweak_done').length, 1);
  assert.deepEqual((await x.c.get(x.base)).json.messages.filter((m) => m.photo_id === r[0]).map((m) => m.body), ['脸亮一点', '已更新到第 2 版', '太亮了', '已更新到第 3 版', '客户已确认']);
  // 再标记又取消：回到已确认；归档后开始下一轮，旧的一轮和对话都还在
  await x.c.put(`${x.base}/revisions/${r[0]}`, { again: true }); await x.c.del(`${x.base}/revisions/${r[0]}`); assert.equal((await rev(r[0])).status, 'confirmed');
  await s.admin.post(x.adm + '/revisions/reset');
  const d = await detail(x.id); assert.equal(d.revisions.length, 0); assert.ok(d.messages.length >= 8);
  assert.deepEqual(d.rounds.map((i) => [i.number, i.items.map((y) => y.status)]), [[1, ['confirmed', 'confirmed']]]);
});

test('精修到齐自动变成「全部交付」并只通知一次；客户没回来看会列入待办', async () => {
  const x = await setup(['DSC1.jpg', 'DSC2.jpg']); await x.c.get(x.base);
  for (const p of x.o) await x.c.put(`${x.base}/favorites/${p}`); await x.c.post(x.base + '/submit');
  await addPhoto(s, x.id, 'DSC1-Edit.jpg', 'retouched'); assert.equal((await card(x.id)).retouch_state, 'partial');
  sql("UPDATE events SET created_at = datetime('now', '-1 hour')");
  await addPhoto(s, x.id, 'DSC2-Edit.jpg', 'retouched'); await addPhoto(s, x.id, 'DSC2-Edit.jpg', 'retouched');
  assert.equal((await card(x.id)).retouch_state, 'delivered'); assert.ok((await todo(x.id)).includes('unseen'));
  assert.equal((await s.admin.get('/api/admin/notifications')).json.list.filter((n) => n.gallery_id === x.id && n.type === 'delivered').length, 1);
  await s.client().get(x.base); assert.ok(!(await todo(x.id)).includes('unseen'));
});

test('回收站：链接马上失效，可以恢复；满 30 天才真的删除；归档不影响客户', async () => {
  const x = await setup(['A.jpg']), dir = path.join(s.dir, 'photos', x.id);
  await s.admin.post(x.adm + '/archive', { on: true }); assert.ok((await card(x.id)).archived_at); assert.equal((await x.c.get(x.base)).status, 200);
  await s.admin.del(x.adm);
  assert.ok((await x.c.get(x.base)).status >= 400); assert.ok((await x.c.get(`/i/${x.t}/${x.o[0]}/full`)).status >= 400);
  assert.equal((await s.admin.get(x.adm)).status, 410); assert.equal((await s.admin.patch(x.adm, { title: 'x' })).status, 410);
  await s.admin.post(`/api/admin/trash/${x.id}/restore`); assert.equal((await x.c.get(x.base)).status, 200);
  await s.admin.post(x.adm + '/link', { action: 'revoke' }); await s.admin.del(x.adm); await s.admin.post(`/api/admin/trash/${x.id}/restore`);
  assert.equal((await x.c.get(x.base)).status, 410, '删除前已停用的链接，恢复后仍然停用');
  await s.admin.del(x.adm);
  assert.equal((await s.admin.call('DELETE', '/api/admin/trash/' + x.id, { title: '错的' })).status, 400); assert.ok(fs.existsSync(dir));
  sql("UPDATE galleries SET deleted_at = datetime('now', '-29 days') WHERE id = ?", x.id);
  const y = await setup(['B.jpg']); await s.admin.del(y.adm); sql("UPDATE galleries SET deleted_at = datetime('now', '-31 days') WHERE id = ?", y.id);
  await s.stop(); s = await start({ dir: s.dir });
  assert.ok(await card(x.id)); assert.ok(fs.existsSync(dir)); assert.equal(await card(y.id), undefined); assert.ok(!fs.existsSync(path.join(s.dir, 'photos', y.id)));
  assert.equal((await s.admin.call('DELETE', '/api/admin/trash/' + x.id, { title: 'Test' })).status, 200); assert.ok(!fs.existsSync(dir));
});

test('亲友看不到备选、对话，也不能标记、留言、申请修改或确认', async () => {
  const x = await setup(['A.jpg']); await s.admin.post(x.adm + '/actors', { name: '妈妈' });
  const gt = (await detail(x.id)).actors.find((a) => a.role === 'guest').token, m = s.client(), b = '/api/g/' + gt;
  await x.c.put(`${x.base}/favorites/${x.o[0]}`, { note: '秘密备注' }); await x.c.post(x.base + '/submit');
  const d = (await m.get(b)).json; assert.deepEqual([d.marks, d.messages, d.favorites], [[], [], []]);
  for (const r of [await m.put(`${b}/marks/${x.o[0]}`, { mark: 'no' }), await m.post(b + '/messages', { photo_id: x.o[0], body: 'hi' }), await m.post(b + '/change-request'), await m.post(`${b}/revisions/${x.o[0]}/confirm`)]) assert.equal(r.status, 403);
  assert.equal((await x.c.get('/api/admin/photos/' + x.o[0] + '/versions')).status, 401);
});
