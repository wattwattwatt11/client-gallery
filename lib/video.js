// 影片：分段上传（断线可以接着传）→ 排队转成网页能顺畅播放的版本 → 变成相册里的一项。原档原封不动保留供下载
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const sharp = require('sharp');

const CHUNK = 16 * 1024 * 1024; // Cloudflare 单次请求最多 100 MB，分段也让断线的损失小一点
const MAX_BYTES = (Number(process.env.VIDEO_MAX_GB) || 10) * 1024 ** 3;
const MAX_SECONDS = 4 * 3600;
const EXT = ['.mp4', '.mov', '.m4v'];
// 只当作 MP4/MOV 来读、只准读本机这个文件：别人塞进来的播放清单不能叫它去读其他档案或网址
const INPUT = (file) => ['-protocol_whitelist', 'file', '-f', 'mov', '-i', 'file:' + file];

function migrate(db) {
  const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  // photo 照片 | gif 会动的图 | video 影片（set_name 固定是 original，旧版本会当成一张有封面的照片）
  if (!has('photos', 'kind')) db.exec("ALTER TABLE photos ADD COLUMN kind TEXT NOT NULL DEFAULT 'photo'");
  if (!has('photos', 'duration')) db.exec('ALTER TABLE photos ADD COLUMN duration REAL');
  if (!has('deliverables', 'duration')) db.exec('ALTER TABLE deliverables ADD COLUMN duration REAL');
  if (!has('galleries', 'allow_download_video')) db.exec('ALTER TABLE galleries ADD COLUMN allow_download_video INTEGER DEFAULT 1');
  // 还在上传或处理的影片；完成后就删掉这一笔，变成 photos 里的一项
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_jobs (
      id TEXT PRIMARY KEY,
      gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
      replace_id INTEGER,             -- 当作哪一部的新版本
      filename TEXT NOT NULL,
      bytes INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,           -- uploading | processing | failed
      error TEXT,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS video_jobs_g ON video_jobs (gallery_id);
  `);
}

const known = (message) => Object.assign(new Error(message), { known: true });

// onReady(job, file) 把处理好的影片写进相册
function create({ q, galleryDir, onReady }) {
  const ready = ['ffmpeg', 'ffprobe'].every((c) => spawnSync(c, ['-version'], { stdio: 'ignore' }).status === 0);
  const incoming = (j) => path.join(galleryDir(j.gallery_id), 'incoming', j.id);
  const get = (id) => q('SELECT * FROM video_jobs WHERE id = ?').get(id);
  const progress = new Map(), writing = new Set();
  let queue = Promise.resolve(), current = null; // 一次只转一部，照片和下载不会被拖慢

  const view = (j) => ({ id: j.id, filename: j.filename, bytes: j.bytes, received: j.received, status: j.status, error: j.error, replace_id: j.replace_id, percent: j.status === 'processing' ? Math.round((progress.get(j.id) || 0) * 100) : null });
  const list = (gid) => q('SELECT * FROM video_jobs WHERE gallery_id = ? ORDER BY created_at, rowid').all(gid).map(view);

  // 同一个文件再选一次，就从上次断掉的地方接着传
  function begin(gid, { filename, bytes, replace_id = null }) {
    const old = q("SELECT * FROM video_jobs WHERE gallery_id = ? AND filename = ? AND bytes = ? AND replace_id IS ? AND status = 'uploading'").get(gid, filename, bytes, replace_id);
    if (old && fs.existsSync(incoming(old))) return old;
    const id = crypto.randomBytes(12).toString('hex');
    q("INSERT INTO video_jobs (id, gallery_id, replace_id, filename, bytes, status) VALUES (?, ?, ?, ?, ?, 'uploading')").run(id, gid, replace_id, filename, bytes);
    const j = get(id);
    fs.mkdirSync(path.dirname(incoming(j)), { recursive: true }); fs.writeFileSync(incoming(j), '');
    return j;
  }

  // 收一段。位置不对就回报目前收到哪里，让浏览器从那里继续
  async function write(j, at, req) {
    if (j.status !== 'uploading') throw Object.assign(known('这部影片已经上传完了'), { status: 409 });
    if (writing.has(j.id) || at !== j.received) throw Object.assign(known('上传位置不对'), { status: 409 });
    writing.add(j.id);
    try {
      let n = 0;
      const cap = Math.min(CHUNK, j.bytes - at);
      const count = new Transform({ transform(d, _, cb) { n += d.length; cb(n > cap ? known('这一段太大了') : null, d); } });
      await pipeline(req, count, fs.createWriteStream(incoming(j), { flags: 'r+', start: at }));
      if (!n) throw known('没有收到内容');
      q("UPDATE video_jobs SET received = ?, updated_at = datetime('now') WHERE id = ?").run(at + n, j.id);
      const now = get(j.id);
      if (now && now.received === now.bytes) {
        q("UPDATE video_jobs SET status = 'processing' WHERE id = ?").run(j.id);
        enqueue(j.id);
      }
      return get(j.id);
    } finally { writing.delete(j.id); }
  }

  function remove(j) {
    if (current?.id === j.id) current.child?.kill('SIGKILL');
    q('DELETE FROM video_jobs WHERE id = ?').run(j.id);
    fs.rmSync(incoming(j), { force: true });
  }

  // ---------- 处理 ----------
  function run(cmd, args, onLine) {
    return new Promise((resolve, reject) => {
      const child = spawn('nice', ['-n', '15', cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      if (current) current.child = child;
      const timer = setTimeout(() => child.kill('SIGKILL'), 6 * 3600e3);
      let out = '', err = '';
      child.stdout.on('data', (d) => { if (onLine) onLine(String(d)); else out += d; });
      child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`${cmd} ${code}: ${err}`)); });
    });
  }
  async function probe(file) {
    let info;
    try { info = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-show_format', '-show_streams', '-of', 'json', 'file:' + file])); }
    catch { throw known('读不到这部影片，文件可能不完整，或不是 MP4 / MOV'); }
    const v = info.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic), a = info.streams.find((s) => s.codec_type === 'audio');
    const duration = Number(info.format.duration) || 0;
    if (!v || !v.width || !duration) throw known('这个文件里没有影片画面');
    if (duration > MAX_SECONDS) throw known('影片太长了，最多 4 小时');
    // 剪辑软件写的导出时间，用来排顺序（马来西亚 / 新加坡时间）
    const made = new Date(info.format.tags?.creation_time || NaN);
    const taken_at = made.getFullYear() > 1980 ? new Date(+made + 8 * 3600e3).toISOString().slice(0, 23).replace('T', ' ') : '';
    return { v, a, duration, rate: Number(info.format.bit_rate) || Infinity, taken_at };
  }
  async function convert(j) {
    const src = incoming(j), dir = galleryDir(j.gallery_id), stored = crypto.randomBytes(12).toString('hex');
    const out = Object.fromEntries([['full', path.extname(j.filename).toLowerCase()], ['web', '.jpg'], ['thumb', '.jpg'], ['play', '.mp4']].map(([s, ext]) => { fs.mkdirSync(path.join(dir, s), { recursive: true }); return [s, path.join(dir, s, stored + ext)]; }));
    const shot = src + '.png';
    try {
      const { v, a, duration, rate, taken_at } = await probe(src);
      // 封面：开头常常是黑的，从一成的地方开始挑一格有代表性的
      await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(Math.min(duration * 0.1, 20)), ...INPUT(src), '-map', `0:${v.index}`, '-vf', 'thumbnail=50', '-frames:v', '1', '-update', '1', '-f', 'image2', '-c:v', 'png', 'file:' + shot]);
      const web = await sharp(shot).resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 86, mozjpeg: true }).toFile(out.web);
      await sharp(shot).resize(800, 800, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toFile(out.thumb);
      // 已经适合网页播放的不重新压缩，只把索引移到开头，点了马上能播
      const good = v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' && Math.max(v.width, v.height) <= 1920 && rate <= 10e6 && (!a || a.codec_name === 'aac');
      const even = (x) => `trunc(${x}/2)*2`;
      const how = good ? ['-c', 'copy'] : ['-vf', `scale='if(gte(iw,ih),${even('min(1920,iw)')},-2)':'if(gte(iw,ih),-2,${even('min(1920,ih)')})',format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '8M', '-bufsize', '16M', '-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
      await run('ffmpeg', ['-v', 'error', '-y', ...INPUT(src), '-map', `0:${v.index}`, ...(a ? ['-map', `0:${a.index}`] : []), ...how, '-map_metadata', '-1', '-movflags', '+faststart', '-progress', 'pipe:1', '-f', 'mp4', 'file:' + out.play], (s) => {
        const m = [...s.matchAll(/out_time_us=(\d+)/g)].at(-1);
        if (m) progress.set(j.id, Math.min(0.99, m[1] / 1e6 / duration));
      });
      if (!get(j.id)) throw known('已取消');
      fs.renameSync(src, out.full);
      onReady(get(j.id), { filename: j.filename, stored, width: web.width, height: web.height, bytes: j.bytes, sha256: null, duration, taken_at });
      q('DELETE FROM video_jobs WHERE id = ?').run(j.id);
    } catch (e) {
      for (const f of Object.values(out)) fs.rmSync(f, { force: true });
      throw e;
    } finally { fs.rmSync(shot, { force: true }); }
  }
  function enqueue(id) {
    queue = queue.then(async () => {
      const j = get(id);
      if (!j || j.status !== 'processing') return;
      current = { id };
      try { await convert(j); } catch (e) {
        if (!get(id)) return; // 处理到一半被取消或相册被删
        if (!e.known) console.error('影片处理失败', id, e);
        q("UPDATE video_jobs SET status = 'failed', error = ?, updated_at = datetime('now') WHERE id = ?").run(e.known ? e.message : '影片处理失败，请重新导出成 MP4（H.264）再上传', id);
        fs.rmSync(incoming(j), { force: true });
      } finally { current = null; progress.delete(id); }
    }).catch((e) => console.error('影片队列出错', e));
  }

  function cleanup() {
    for (const j of q("SELECT * FROM video_jobs WHERE (status = 'uploading' AND updated_at < datetime('now', '-3 days')) OR (status = 'failed' AND updated_at < datetime('now', '-7 days'))").all()) if (!writing.has(j.id)) remove(j);
  }
  // 重启时处理到一半的：从头再来
  for (const { id } of q("SELECT id FROM video_jobs WHERE status = 'processing' ORDER BY created_at").all()) if (ready) enqueue(id);
  cleanup(); setInterval(cleanup, 3600e3).unref();
  return { ready, get, list, view, begin, write, remove };
}
module.exports = { migrate, create, EXT, CHUNK, MAX_BYTES };
