// 用 v1.0.0 的真实代码建立数据，再用新版本打开；最后退回 v1.0.0 确认不会变成公开
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { start, addPhoto, ROOT } = require('./helper');
test('旧数据升级：原链接、原密码、下载设置继续有效；退回旧版也不会公开', async (t) => {
  let old; try { old = execFileSync('git', ['show', 'v1.0.0:server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('没有 v1.0.0 标签'); }
  const script = path.join(ROOT, `.v1-test-${process.pid}.js`); fs.writeFileSync(script, old);
  try {
    let s = await start({ script }); const dir = s.dir;
    const mk = async (o) => (await s.admin.post('/api/admin/galleries', { title: 'Old', ...o })).json.id;
    const PW = 'old-0520'; // 不能只用 0520：时间「…:05」后面紧接「2026」时会碰巧出现
    const locked = await mk({ password: PW }), open = await mk({});
    const p = await addPhoto(s, open, 'a.jpg'); await s.admin.patch('/api/admin/galleries/' + open, { allow_download: 0 });
    await s.client().put(`/api/g/${open}/favorites/${p}`, { note: '旧备注' });
    await s.stop();
    s = await start({ dir });
    const c = s.client();
    const r = (await c.get('/api/g/' + open)).json;
    assert.equal(r.favorites[0].note, '旧备注'); assert.equal(r.gallery.can.original, false); assert.equal(r.gallery.expires_at, null);
    assert.equal((await c.get('/api/g/' + locked)).status, 403);
    assert.equal((await c.post(`/api/g/${locked}/auth`, { password: PW })).status, 200);
    assert.equal((await c.get('/api/g/' + locked)).status, 200);
    await s.stop();
    s = await start({ dir }); await s.stop(); // 再启动一次，迁移不重复执行
    for (const f of ['gallery.db', 'gallery.db-wal']) if (fs.existsSync(path.join(dir, f))) assert.ok(!fs.readFileSync(path.join(dir, f)).includes(PW), f + ' 里不能有明文密码');
    s = await start({ dir, script });
    assert.equal((await s.client().get('/api/g/' + locked)).status, 403, '退回旧版后仍然锁住');
    assert.equal((await s.client().get('/api/g/' + open)).json.favorites[0].note, '旧备注');
    await s.stop();
  } finally { fs.rmSync(script, { force: true }); }
});

test('v2.0.0 升级到新版：待办、版本、快照补齐；退回 v2.0.0 再回来，资料都在，回收站不会重新公开', async (t) => {
  const old = path.join(ROOT, `.v2-test-${process.pid}`); fs.mkdirSync(old);
  try {
    try { execFileSync('sh', ['-c', 'git archive v2.0.0 server.js lib public | tar x -C "$0"', old], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] }); if (!fs.existsSync(old + '/server.js')) throw 0; } catch { return t.skip('没有 v2.0.0 标签'); }
    const script = path.join(old, 'server.js');
    let s = await start({ script }); const dir = s.dir;
    const mk = async () => { const { id } = (await s.admin.post('/api/admin/galleries', { title: 'Old' })).json; return { id, t: (await s.admin.get('/api/admin/galleries/' + id)).json.actors[0].token }; };
    const a = await mk(), b = await mk();
    const p1 = await addPhoto(s, a.id, 'DSC1.jpg'), p2 = await addPhoto(s, a.id, 'DSC2.jpg'), q1 = await addPhoto(s, b.id, 'X.jpg');
    let c = s.client();
    await c.put(`/api/g/${a.t}/favorites/${p1}`, { note: '旧备注' }); await c.post(`/api/g/${a.t}/submit`);
    const r1 = await addPhoto(s, a.id, 'DSC1-Edit.jpg', 'retouched'), r2 = await addPhoto(s, a.id, 'DSC2-Edit.jpg', 'retouched');
    await c.put(`/api/g/${a.t}/revisions/${r1}`, { note: '亮一点', again: true }); await c.put(`/api/g/${a.t}/revisions/${r2}`, { note: '暗一点', again: true });
    await c.post(`/api/g/${a.t}/revisions/submit`); await addPhoto(s, a.id, 'DSC1-Edit.jpg', 'retouched');
    await c.put(`/api/g/${b.t}/favorites/${q1}`, { note: '新的' }); await c.post(`/api/g/${b.t}/submit`);
    await s.stop();

    s = await start({ dir }); await s.stop(); s = await start({ dir }); // 迁移跑两次也一样
    let list = (await s.admin.get('/api/admin/galleries')).json, A = list.find((g) => g.id === a.id), B = list.find((g) => g.id === b.id);
    assert.deepEqual([A.selection_state, A.retouch_state, A.tweak_state, A.unread, A.unlinked], ['locked', 'delivered', 'working', 0, 0]);
    assert.deepEqual(B.todos.map((x) => x.type), ['submit']);
    let d = (await s.admin.get('/api/admin/galleries/' + a.id)).json;
    assert.deepEqual(d.revisions.map((r) => r.status).sort(), ['open', 'updated']); assert.equal(d.rounds.length, 2);
    await addPhoto(s, a.id, 'DSC2-Edit.jpg', 'retouched');
    await s.client().post(`/api/g/${a.t}/revisions/${r1}/confirm`);
    await s.admin.del('/api/admin/galleries/' + b.id);
    await s.stop();

    s = await start({ dir, script }); c = s.client();
    assert.equal((await c.get('/api/g/' + b.t)).status, 410, '回收站里的相册在旧版也打不开');
    d = (await c.get('/api/g/' + a.t)).json; assert.equal(d.favorites[0].note, '旧备注'); assert.equal(d.revisions.length, 2);
    assert.equal((await c.get(`/i/${a.t}/${r2}/full`)).status, 200);
    await addPhoto(s, a.id, 'DSC2-Edit.jpg', 'retouched'); await c.put(`/api/g/${a.t}/revisions/${r2}`, { note: '旧版期间提的', again: true });
    await s.stop();

    s = await start({ dir });
    d = (await s.admin.get('/api/admin/galleries/' + a.id)).json;
    assert.equal(d.photos.find((p) => p.id === r2).version, 3); assert.equal(d.revisions.find((r) => r.photo_id === r2).status, 'open'); assert.equal(d.revisions.find((r) => r.photo_id === r1).status, 'confirmed');
    await s.stop();
  } finally { fs.rmSync(old, { recursive: true, force: true }); }
});

test('v4.1.0 升级到多账号：相册都归站长、品牌通知照旧；退回 v4.1.0 仍打得开', async (t) => {
  const old = path.join(ROOT, `.v41-test-${process.pid}`); fs.mkdirSync(old);
  try {
    try { execFileSync('sh', ['-c', 'git archive v4.1.0 server.js lib public | tar x -C "$0"', old], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] }); if (!fs.existsSync(old + '/server.js')) throw 0; } catch { return t.skip('没有 v4.1.0 标签'); }
    const script = path.join(old, 'server.js');
    let s = await start({ script }); const dir = s.dir;
    const id = (await s.admin.post('/api/admin/galleries', { title: 'Old' })).json.id, tok = (await s.admin.get('/api/admin/galleries/' + id)).json.actors[0].token;
    const p = await addPhoto(s, id, 'a.jpg'); await s.client().put(`/api/g/${tok}/favorites/${p}`, { note: '旧备注' });
    await s.admin.put('/api/admin/brand', { name: 'Studio Old' }); await s.admin.put('/api/admin/settings', { notify_emails: 'a@b.co, c@d.co' }); await s.stop();
    s = await start({ dir }); await s.stop(); s = await start({ dir });
    assert.equal((await s.admin.get('/api/admin/galleries')).json.length, 1); assert.equal((await s.admin.get('/api/admin/brand')).json.name, 'Studio Old'); assert.equal((await s.admin.get('/api/admin/settings')).json.notify_emails, 'a@b.co, c@d.co');
    assert.equal((await s.client().get('/api/g/' + tok)).json.favorites[0].note, '旧备注'); assert.equal((await s.client().get('/')).headers.get('location'), '/admin');
    const id2 = (await s.admin.post('/api/admin/galleries', { title: 'New' })).json.id; await s.stop();
    s = await start({ dir, script }); assert.equal((await s.admin.get('/api/admin/galleries')).json.length, 2); await s.admin.post('/api/admin/galleries', { title: 'Made in old' }); await s.stop();
    s = await start({ dir }); assert.equal((await s.admin.get('/api/admin/galleries')).json.length, 3); assert.equal((await s.admin.get('/api/admin/galleries/' + id2)).status, 200); await s.stop();
  } finally { fs.rmSync(old, { recursive: true, force: true }); }
});

test('v5.0.0 升级后加了影片和动图；退回 v5.0.0 仍打得开、下载得到，再回来也都在', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('没有安装 ffmpeg');
  const old = path.join(ROOT, `.v5-test-${process.pid}`); fs.mkdirSync(old);
  try {
    try { execFileSync('sh', ['-c', 'git archive v5.0.0 server.js lib public | tar x -C "$0"', old], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] }); if (!fs.existsSync(old + '/server.js')) throw 0; } catch { return t.skip('没有 v5.0.0 标签'); }
    const script = path.join(old, 'server.js'), f = path.join(old, 'a.mp4'); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=1', '-pix_fmt', 'yuv420p', f]);
    let s = await start({ script }); const dir = s.dir, id = (await s.admin.post('/api/admin/galleries', { title: 'Old' })).json.id; await addPhoto(s, id, 'a.jpg'); await s.stop();
    s = await start({ dir }); const buf = fs.readFileSync(f), get = async () => (await s.admin.get('/api/admin/galleries/' + id)).json, tok = (await get()).actors[0].token;
    const j = (await s.admin.post(`/api/admin/galleries/${id}/videos`, { filename: 'a.mp4', bytes: buf.length })).json;
    await fetch(`${s.base}/api/admin/videos/${j.id}?at=0`, { method: 'PUT', headers: { cookie: s.admin.cookie(), 'content-type': 'application/octet-stream' }, body: buf });
    let v; for (let i = 0; i < 200 && !v; i++) { v = (await get()).photos.find((p) => p.kind === 'video'); await new Promise((r) => setTimeout(r, 50)); }
    await s.stop();
    s = await start({ dir, script }); const c = s.client();
    assert.equal((await c.get('/api/g/' + tok)).json.photos.length, 2); assert.equal((await c.get(`/i/${tok}/${v.id}/thumb`)).status, 200); assert.deepEqual((await c.get(`/i/${tok}/${v.id}/full`)).buf, buf); await addPhoto(s, id, 'b.jpg'); await s.stop();
    s = await start({ dir }); assert.deepEqual((await get()).photos.map((p) => p.kind).sort(), ['photo', 'photo', 'video']); assert.equal((await s.client().get(`/i/${tok}/${v.id}/play`)).status, 200); await s.stop();
  } finally { fs.rmSync(old, { recursive: true, force: true }); }
});
