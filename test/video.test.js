const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sharp = require('sharp');
const { start, addPhoto, gallery } = require('./helper');
const skip = spawnSync('ffmpeg', ['-version']).status === 0 ? false : '没有安装 ffmpeg';
let s, dir; before(async () => { s = await start({ env: { VIDEO_MAX_GB: '1' } }); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vid-')); });
after(async () => { await s.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
function film(name, { size = '320x180', codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'], audio = true, sec = 1 } = {}) {
  const f = path.join(dir, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=${sec}`, ...(audio ? ['-f', 'lavfi', '-i', `sine=duration=${sec}`, '-c:a', 'aac'] : []), ...codec, f]);
  return fs.readFileSync(f);
}
const info = (buf) => { const f = path.join(dir, 'probe.mp4'); fs.writeFileSync(f, buf); return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', f])).streams; };
const begin = (gid, filename, buf, who = s.admin, extra = {}) => who.post(`/api/admin/galleries/${gid}/videos`, { filename, bytes: buf.length ?? buf, ...extra });
const put = async (id, at, buf, who = s.admin) => { const r = await fetch(`${s.base}/api/admin/videos/${id}?at=${at}`, { method: 'PUT', headers: { cookie: who.cookie(), 'content-type': 'application/octet-stream' }, body: buf }); return { status: r.status, json: await r.json() }; };
const jobs = async (gid) => (await s.admin.get(`/api/admin/galleries/${gid}/videos`)).json;
async function settle(gid) { for (let i = 0; i < 400; i++) { const l = await jobs(gid); if (!l.some((j) => j.status === 'processing')) return l; await new Promise((r) => setTimeout(r, 50)); } throw new Error('等太久'); }
async function upload(gid, name, buf, extra) { const j = (await begin(gid, name, buf, s.admin, extra)).json; const r = await put(j.id, 0, buf); assert.equal(r.status, 200); return settle(gid); }
const items = async (gid) => (await s.admin.get('/api/admin/galleries/' + gid)).json.photos;
const gif = () => sharp(Buffer.from(Array.from({ length: 40 * 30 * 3 * 3 }, (_, i) => (i * 7 + Math.floor(i / 3600) * 90) % 255)), { raw: { width: 40, height: 90, channels: 3, pageHeight: 30 } }).gif({ delay: [100, 100, 100] }).toBuffer();
async function addGif(gid, name, buf, set = 'original', q = '') { const fd = new FormData(); fd.append('file', new Blob([buf]), name); return s.admin.call('POST', `/api/admin/galleries/${gid}/photos?set=${set}${q}`, fd); }

test('影片分段上传，断了可以接着传；客户可以拖进度条看、下载原档', { skip }, async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(), buf = film('SDE.mp4'), cut = buf.length >> 1;
  await addPhoto(s, g.id, 'a.jpg');
  const a = (await begin(g.id, 'SDE.mp4', buf)).json;
  assert.equal((await put(a.id, 0, buf.subarray(0, cut))).json.received, cut);
  assert.equal((await put(a.id, 0, buf.subarray(0, cut))).json.received, cut, '位置不对时回报真正的位置');
  const b = (await begin(g.id, 'SDE.mp4', buf)).json; assert.deepEqual([b.id, b.received], [a.id, cut], '再选同一个文件会接着传');
  assert.equal((await c.get('/api/g/' + t)).json.photos.length, 1, '没传完客户看不到');
  await put(a.id, cut, buf.subarray(cut)); assert.deepEqual(await settle(g.id), []);
  const v = (await c.get('/api/g/' + t)).json.photos.find((p) => p.kind === 'video');
  assert.equal(v.set_name, 'video'); assert.equal(v.size, buf.length); assert.ok(Math.abs(v.duration - 1) < 0.2); assert.deepEqual([v.width, v.height], [320, 180]);
  assert.deepEqual((await c.get(`/i/${t}/${v.id}/full`)).buf, buf, '原档没有被改动');
  const part = await c.get(`/i/${t}/${v.id}/play`, { range: 'bytes=0-99' }); assert.equal(part.status, 206); assert.equal(part.headers.get('content-type'), 'video/mp4');
  for (const z of ['thumb', 'web']) assert.equal((await sharp((await c.get(`/i/${t}/${v.id}/${z}`)).buf).metadata()).format, 'jpeg');
  assert.equal((await s.admin.get('/api/admin/galleries')).json.find((x) => x.id === g.id).video_count, 1);
});
test('影片不能选去精修、不进文件夹、不打包；下载开关独立；亲友能看不能下载', { skip }, async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(); await addPhoto(s, g.id, 'a.jpg'); await upload(g.id, 'a.mp4', film('a.mp4'));
  const v = (await items(g.id)).find((p) => p.kind === 'video');
  assert.equal((await c.put(`/api/g/${t}/marks/${v.id}`, { mark: 'yes' })).status, 404); assert.equal((await c.put(`/api/g/${t}/favorites/${v.id}`)).status, 404);
  const f = (await s.admin.post(`/api/admin/galleries/${g.id}/folders`, { name: 'F' })).json.id;
  await s.admin.post(`/api/admin/galleries/${g.id}/photos/move`, { folder_id: f, photo_ids: [v.id] }); assert.equal((await items(g.id)).find((p) => p.id === v.id).folder_id, null);
  assert.deepEqual((await c.get(`/api/g/${t}/downloads`)).json.map((x) => [x.scope, x.count]), [['original', 1]]);
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_original: 0 }); assert.equal((await c.get(`/i/${t}/${v.id}/full`)).status, 200);
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_video: 0 }); assert.equal((await c.get(`/i/${t}/${v.id}/full`)).status, 403); assert.equal((await c.get(`/i/${t}/${v.id}/play`)).status, 200);
  await s.admin.patch('/api/admin/galleries/' + g.id, { allow_download_video: 1 });
  await s.admin.post(`/api/admin/galleries/${g.id}/actors`, { name: '妈妈' });
  const guest = (await s.admin.get('/api/admin/galleries/' + g.id)).json.actors.find((a) => a.role === 'guest').token;
  assert.equal((await c.get(`/i/${guest}/${v.id}/play`)).status, 200); assert.equal((await c.get(`/i/${guest}/${v.id}/full`)).status, 403);
  await s.admin.post(`/api/admin/galleries/${g.id}/password`, { password: '1234' });
  assert.equal((await s.client().get(`/i/${t}/${v.id}/play`)).status, 403, '有密码时影片也锁住');
});
test('不适合网页的影片会转成 1080p 以内的 H.264，直式的也对', { skip }, async () => {
  const g = await gallery(s);
  await upload(g.id, 'big.mov', film('big.mov', { size: '2560x1440', codec: ['-c:v', 'mpeg4'], audio: false }));
  await upload(g.id, 'tall.mov', film('tall.mov', { size: '1080x2160', codec: ['-c:v', 'libx264', '-pix_fmt', 'yuv422p'] }));
  const l = await items(g.id), of = async (n) => info((await s.admin.get(`/img/${l.find((p) => p.filename === n).id}/play`)).buf).find((x) => x.codec_type === 'video');
  const a = await of('big.mov'), b = await of('tall.mov');
  assert.deepEqual([a.codec_name, a.pix_fmt, a.width, a.height], ['h264', 'yuv420p', 1920, 1080]); assert.deepEqual([b.pix_fmt, b.width, b.height], ['yuv420p', 960, 1920]);
});
test('同名影片变成新版本，可以换回旧版；删除后文件都清掉', { skip }, async () => {
  const g = await gallery(s); await upload(g.id, 'x.mp4', film('x.mp4')); await upload(g.id, 'x.mp4', film('x2.mp4', { sec: 2 }));
  let [v, ...rest] = await items(g.id); assert.equal(rest.length, 0); assert.equal(v.version, 2); assert.ok(v.duration > 1.8);
  await upload(g.id, 'y.mp4', film('y.mp4', { sec: 3 }), { replace: v.id }); [v] = await items(g.id); assert.deepEqual([v.filename, v.version], ['y.mp4', 3]);
  const old = (await s.admin.get(`/api/admin/photos/${v.id}/versions`)).json.at(-1);
  await s.admin.post(`/api/admin/photos/${v.id}/versions/${old.id}/use`); [v] = await items(g.id); assert.ok(v.duration < 1.2);
  await s.admin.del('/api/admin/photos/' + v.id);
  for (const d of ['full', 'web', 'thumb', 'play', 'incoming']) assert.deepEqual(fs.readdirSync(path.join(s.dir, 'photos', g.id, d)), [], d);
});
test('坏档、假影片、播放清单都会说明原因，不留下东西', { skip }, async () => {
  const g = await gallery(s), secret = path.join(dir, 'secret.txt'); fs.writeFileSync(secret, 'x');
  for (const [n, b] of [['bad.mp4', Buffer.from('not a video')], ['list.mp4', Buffer.from(`#EXTM3U\n#EXTINF:1,\nfile://${secret}\n`)]]) {
    const [j] = await upload(g.id, n, b); assert.equal(j.status, 'failed'); assert.match(j.error, /读不到这部影片/); await s.admin.del('/api/admin/videos/' + j.id);
  }
  assert.deepEqual(await items(g.id), []); assert.deepEqual(await jobs(g.id), []); assert.deepEqual(fs.readdirSync(path.join(s.dir, 'photos', g.id, 'incoming')), []);
  assert.equal((await begin(g.id, 'a.exe', 10)).status, 400); assert.equal((await begin(g.id, 'a.mp4', 0)).status, 400); assert.equal((await begin(g.id, 'a.mp4', 2 * 1024 ** 3)).status, 413);
  const j = (await begin(g.id, '../../a.mp4', 5)).json; assert.equal(j.filename, 'a.mp4'); assert.equal((await put(j.id, 0, Buffer.alloc(9))).status, 400, '不能传得比说好的多');
});
test('别的摄影师和没登录的人碰不到上传', { skip }, async () => {
  const g = await gallery(s), j = (await begin(g.id, 'a.mp4', 50)).json, c = s.client();
  assert.equal((await put(j.id, 0, Buffer.alloc(5), c)).status, 401); assert.equal((await c.del('/api/admin/videos/' + j.id)).status, 401); assert.equal((await c.get(`/api/admin/galleries/${g.id}/videos`)).status, 401);
  assert.equal((await s.admin.del('/api/admin/videos/' + j.id)).status, 200); assert.deepEqual(await jobs(g.id), []);
});
test('处理到一半重启：重新处理，不会不见', { skip }, async () => {
  let x = await start(); const { dir: d } = x, id = (await x.admin.post('/api/admin/galleries', { title: 'R' })).json.id; await x.stop();
  const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(path.join(d, 'gallery.db')), buf = film('r.mp4');
  db.prepare("INSERT INTO video_jobs (id, gallery_id, filename, bytes, received, status) VALUES ('abc', ?, 'r.mp4', ?, ?, 'processing')").run(id, buf.length, buf.length); db.close();
  fs.mkdirSync(path.join(d, 'photos', id, 'incoming'), { recursive: true }); fs.writeFileSync(path.join(d, 'photos', id, 'incoming', 'abc'), buf);
  x = await start({ dir: d });
  try { let p = []; for (let i = 0; i < 200 && !p.length; i++) { p = (await x.admin.get('/api/admin/galleries/' + id)).json.photos; await new Promise((r) => setTimeout(r, 50)); } assert.equal(p[0]?.kind, 'video'); } finally { await x.stop(); }
});
test('GIF 会动、不能选去精修、下载是原档；精修里的 GIF 不用配原片', async () => {
  const g = await gallery(s), t = await g.token(), c = s.client(), buf = await gif();
  const a = (await addGif(g.id, 'fun.gif', buf)).json.id, b = (await addGif(g.id, 'done.gif', buf, 'retouched')).json.id, p = await addPhoto(s, g.id, 'p.jpg');
  const m = await sharp((await c.get(`/i/${t}/${a}/anim`)).buf, { animated: true }).metadata(); assert.equal(m.pages, 3);
  const meta = (await c.get('/api/g/' + t)).json.photos.find((x) => x.id === a); assert.deepEqual([meta.kind, meta.width, meta.height], ['gif', 40, 30]);
  assert.deepEqual((await c.get(`/i/${t}/${a}/full`)).buf, buf); assert.equal((await c.put(`/api/g/${t}/favorites/${a}`)).status, 404);
  assert.equal((await c.get(`/i/${t}/${p}/anim`)).status, 404); assert.equal((await c.get(`/i/${t}/${a}/play`)).status, 404);
  const d = (await s.admin.get('/api/admin/galleries/' + g.id)).json; assert.equal(d.gallery.unlinked, 0); assert.equal(d.photos.find((x) => x.id === b).source_state, 'none');
  assert.equal((await addGif(g.id, 'q.gif', buf, 'original', '&replace=' + p)).status, 400, '动图不能盖掉照片');
});
