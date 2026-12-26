const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { start, addPhoto, gallery } = require('./helper');
let s; before(async () => { s = await start(); }); after(() => s.stop());
const names = (zip) => [...zip.toString('latin1').matchAll(/PK\x01\x02.{42}/gs)].map((m) => { const n = Buffer.from(m[0], 'latin1').readUInt16LE(28); return zip.subarray(m.index + 46, m.index + 46 + n).toString('utf8'); });
async function wait(c, t, id, want = (j) => j.status !== 'preparing') { for (let i = 0; i < 200; i++) { const j = (await c.get(`/api/g/${t}/downloads/${id}`)).json; if (want(j)) return j; await new Promise((r) => setTimeout(r, 25)); } throw new Error('等太久'); }
const stats = async (id) => (await s.admin.get(`/api/admin/galleries/${id}/stats`)).json;

test('连点五次只产生一个任务，完成后只算一次下载', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(); await c.get('/api/g/' + t);
  await addPhoto(s, g.id, 'a.jpg', 'retouched'); await addPhoto(s, g.id, 'a.jpg');
  const js = await Promise.all(Array.from({ length: 5 }, () => c.post(`/api/g/${t}/downloads`, { scope: 'retouched' })));
  assert.equal(new Set(js.map((j) => j.json.id)).size, 1);
  const j = await wait(c, t, js[0].json.id);
  assert.equal((await stats(g.id)).totals.zips, 0, '还没下载不能算成功');
  for (let i = 0; i < 2; i++) assert.deepEqual(names((await c.get(`/api/g/${t}/downloads/${j.id}/0`)).buf), ['01_精修成片/a.jpg']);
  await wait(c, t, j.id, (x) => x.status === 'done');
  const st = await stats(g.id);
  assert.equal(st.totals.zips, 1); assert.equal(st.jobs.length, 1); assert.equal(st.jobs[0].clicks, 5);
});
test('全部下载时精修、原片、文件夹分开放', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client();
  const o = await addPhoto(s, g.id, 'a.jpg'); await addPhoto(s, g.id, 'a.jpg', 'retouched');
  const f = (await s.admin.post(`/api/admin/galleries/${g.id}/folders`, { name: '敬茶' })).json.id;
  await s.admin.post(`/api/admin/galleries/${g.id}/photos/move`, { folder_id: f, photo_ids: [o] });
  const j = await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'all' })).json.id);
  assert.deepEqual(names((await c.get(`/api/g/${t}/downloads/${j.id}/0`)).buf).sort(), ['01_精修成片/a.jpg', '02_调色原片/敬茶/a.jpg']); // 打包时先后不固定，只看有哪些
});
test('断点续传：只拿开头不算完成，拿到结尾才算', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(); await addPhoto(s, g.id, 'a.jpg');
  const j = await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json.id), u = `/api/g/${t}/downloads/${j.id}/0`;
  assert.equal((await c.get(u, { range: 'bytes=0-1' })).status, 206);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await wait(c, t, j.id)).status, 'ready');
  await c.get(u, { range: 'bytes=2-' });
  await wait(c, t, j.id, (x) => x.status === 'done');
});
test('打包后撤销链接、关闭下载、替换照片，旧的包都拿不到；别的链接也拿不到', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(); await addPhoto(s, g.id, 'a.jpg');
  const j = await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json.id), u = `/api/g/${t}/downloads/${j.id}/0`;
  const b = await gallery(s); assert.equal((await c.get(`/api/g/${await b.token()}/downloads/${j.id}/0`)).status, 404);
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { action: 'revoke' }); assert.equal((await c.get(u)).status, 410);
  await s.admin.post(`/api/admin/galleries/${g.id}/link`, { action: 'restore' });
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_original: 0 }); assert.equal((await c.get(u)).status, 403);
  assert.equal((await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).status, 404);
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_original: 1 }); assert.equal((await c.get(u)).status, 200);
  await addPhoto(s, g.id, 'a.jpg'); assert.equal((await c.get(u)).status, 410);
});
test('打包失败：不算成功，后台看得到原因，可以重试', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(); await addPhoto(s, g.id, 'a.jpg'); await addPhoto(s, g.id, 'b.jpg');
  const dir = path.join(s.dir, 'photos', g.id, 'full'), f = path.join(dir, fs.readdirSync(dir)[1]); fs.renameSync(f, f + '.x');
  const j = await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json.id);
  assert.equal(j.status, 'failed');
  const st = await stats(g.id); assert.equal(st.totals.zips, 0); assert.equal(st.jobs[0].error, '有照片文件找不到');
  fs.renameSync(f + '.x', f);
  assert.equal((await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json.id)).status, 'ready');
});
test('单张：一分钟内重复下载只算一次', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(), p = await addPhoto(s, g.id, 'a.jpg');
  for (let i = 0; i < 3; i++) await c.get(`/i/${t}/${p}/full`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await stats(g.id)).totals.downloads, 1);
});
test('大包分卷，每卷可以单独下载', async () => {
  const x = await start({ env: { DOWNLOAD_PART_MB: '0.0005' } });
  try {
    const g = await gallery(x), t = await g.token(), c = x.client(); for (const n of ['a', 'b', 'c']) await addPhoto(x, g.id, n + '.jpg');
    const j = await wait(c, t, (await c.post(`/api/g/${t}/downloads`, { scope: 'original' })).json.id);
    assert.ok(j.parts.length > 1); assert.equal(j.parts.reduce((a, p) => a + p.file_count, 0), 3);
    await c.get(`/api/g/${t}/downloads/${j.id}/0`); await wait(c, t, j.id, (v) => v.parts[0].sent);
    assert.equal((await wait(c, t, j.id)).status, 'ready');
    for (const p of j.parts.slice(1)) await c.get(`/api/g/${t}/downloads/${j.id}/${p.idx}`);
    await wait(c, t, j.id, (v) => v.status === 'done');
  } finally { await x.stop(); }
});
