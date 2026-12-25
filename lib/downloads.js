// 下载任务：先在服务器打包成临时 ZIP（大包分卷），再让客户下载。支持断点续传和单卷重试
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { ZipArchive } = require('archiver');

const PART_BYTES = (Number(process.env.DOWNLOAD_PART_MB) || 500) * 1e6;
const KEEP_HOURS = 24;

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS download_jobs (
      id TEXT PRIMARY KEY,
      gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
      actor_id INTEGER, actor_role TEXT NOT NULL, actor_name TEXT DEFAULT '',
      visitor TEXT DEFAULT '', device TEXT DEFAULT '',
      scope TEXT NOT NULL, label TEXT NOT NULL,
      fingerprint TEXT NOT NULL,      -- 包含哪些照片的哪个版本；照片有变动就不再共用旧的包
      file_count INTEGER NOT NULL, total_bytes INTEGER NOT NULL,
      status TEXT NOT NULL,           -- preparing 打包中 | ready 可下载 | done 全部发出 | failed 失败 | expired 已过期
      error TEXT,
      clicks INTEGER DEFAULT 1,       -- 同一个任务被点了几次
      created_at TEXT DEFAULT (datetime('now')), completed_at TEXT, expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS jobs_g ON download_jobs (gallery_id, created_at);
    CREATE TABLE IF NOT EXISTS download_parts (
      job_id TEXT NOT NULL REFERENCES download_jobs(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      file_count INTEGER NOT NULL, bytes INTEGER NOT NULL,
      name TEXT NOT NULL,
      sent_at TEXT,                   -- 服务器已完整发出
      interrupted INTEGER DEFAULT 0,  -- 中途断线次数
      PRIMARY KEY (job_id, idx)
    );
  `);
}

// 按顺序切成分卷，每卷不超过上限
function split(files) {
  const parts = []; let cur = null;
  for (const f of files) {
    if (!cur || cur.bytes + f.size > PART_BYTES) parts.push(cur = { files: [], bytes: 0 });
    cur.files.push(f); cur.bytes += f.size;
  }
  return parts;
}

// collect(g, scope) → { label, files: [{ id, stored, src, name, size }] }
function create({ q, dir, onStart, onDone, onFail }) {
  fs.mkdirSync(dir, { recursive: true });
  const progress = new Map(); // 打包中的任务已处理几张
  let queue = Promise.resolve(); // 一次只打一个包，避免拖慢网站
  const jobDir = (id) => path.join(dir, id);
  const partPath = (id, i) => path.join(jobDir(id), i + '.zip');
  const fingerprint = (scope, files) => crypto.createHash('sha256').update(scope + '|' + files.map((f) => `${f.id}:${f.stored}:${f.name}`).join('|')).digest('hex').slice(0, 32);
  const get = (id) => q('SELECT * FROM download_jobs WHERE id = ?').get(id);
  const partsOf = (id) => q('SELECT * FROM download_parts WHERE job_id = ? ORDER BY idx').all(id);

  function begin(g, actor, meta, scope, { label, files, zip = label }) {
    const fp = fingerprint(scope, files);
    const same = q(`SELECT * FROM download_jobs WHERE gallery_id = ? AND actor_role = ? AND actor_id IS ? AND fingerprint = ?
      AND (status = 'preparing' OR (status IN ('ready', 'done') AND expires_at > datetime('now'))) LIMIT 1`).get(g.id, actor.role, actor.id, fp);
    if (same) { q('UPDATE download_jobs SET clicks = clicks + 1 WHERE id = ?').run(same.id); return get(same.id); }
    const total = files.reduce((a, f) => a + f.size, 0);
    const disk = fs.statfsSync(dir);
    if (disk.bavail * disk.bsize < total * 1.1 + 2e9) throw Object.assign(new Error('服务器空间暂时不足，请稍后再试或联系摄影师'), { status: 507 });
    const id = crypto.randomBytes(12).toString('hex');
    q(`INSERT INTO download_jobs (id, gallery_id, actor_id, actor_role, actor_name, visitor, device, scope, label, fingerprint, file_count, total_bytes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preparing')`)
      .run(id, g.id, actor.id, actor.role, actor.name, meta.visitor, meta.device, scope, label, fp, files.length, total);
    progress.set(id, 0);
    onStart(get(id));
    queue = queue.then(() => build(id, g, zip, files)).catch((e) => console.error('打包队列出错', e));
    return get(id);
  }

  async function build(id, { title, lang }, label, files) {
    try {
      if (!get(id)) return; // 排队时相册被删了
      fs.mkdirSync(jobDir(id), { recursive: true });
      const parts = split(files);
      const base = `${title} - ${label}`.replace(/[\\/:*?"<>|]/g, '_');
      for (const [i, part] of parts.entries()) {
        const zip = new ZipArchive({ store: true }); // JPG 已压缩，不再压缩，速度最快
        zip.on('warning', (e) => zip.destroy(e)); // 少了照片就算失败，不能悄悄漏掉
        zip.on('entry', () => progress.set(id, (progress.get(id) || 0) + 1));
        const out = pipeline(zip, fs.createWriteStream(partPath(id, i)));
        out.catch(() => {});
        for (const f of part.files) { fs.accessSync(f.src, fs.constants.R_OK); zip.file(f.src, { name: f.name }); }
        await Promise.all([zip.finalize(), out]);
        q('INSERT INTO download_parts (job_id, idx, file_count, bytes, name) VALUES (?, ?, ?, ?, ?)')
          .run(id, i, part.files.length, fs.statSync(partPath(id, i)).size, base + (parts.length > 1 ? (lang === 'en' ? ` (${i + 1} of ${parts.length})` : `（${i + 1}／${parts.length}）`) : '') + '.zip');
      }
      q(`UPDATE download_jobs SET status = 'ready', expires_at = datetime('now', '+${KEEP_HOURS} hours') WHERE id = ?`).run(id);
    } catch (e) {
      console.error('打包失败', id, e);
      fail(id, e.code === 'ENOENT' ? '有照片文件找不到' : e.message);
    } finally { progress.delete(id); }
  }
  function fail(id, error) {
    fs.rmSync(jobDir(id), { recursive: true, force: true });
    if (q("UPDATE download_jobs SET status = 'failed', error = ? WHERE id = ?").run(String(error).slice(0, 200), id).changes) onFail(get(id));
  }

  // 给页面看的进度
  const view = (job) => ({
    id: job.id, label: job.label, status: job.status, file_count: job.file_count, total_bytes: job.total_bytes,
    prepared: job.status === 'preparing' ? progress.get(job.id) || 0 : job.file_count, error: job.status === 'failed' ? '打包失败，请再试一次' : null,
    expires_at: job.expires_at,
    parts: job.status === 'preparing' ? [] : partsOf(job.id).map(({ idx, file_count, bytes, sent_at }) => ({ idx, file_count, bytes, sent: !!sent_at })),
  });

  function send(req, res, job, idx, { count }) {
    const part = q('SELECT * FROM download_parts WHERE job_id = ? AND idx = ?').get(job.id, idx);
    if (!part) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    res.once('close', () => {
      if (req.method !== 'GET' || !count) return;
      // 断点续传时，最后一段发完才算完整发出
      const range = /bytes \d+-(\d+)\/(\d+)/.exec(res.getHeader('content-range') || '');
      const last = res.statusCode === 200 || (res.statusCode === 206 && range && +range[1] === +range[2] - 1);
      if (!res.writableFinished) { q('UPDATE download_parts SET interrupted = interrupted + 1 WHERE job_id = ? AND idx = ?').run(job.id, part.idx); return; }
      if (!last) return;
      q("UPDATE download_parts SET sent_at = COALESCE(sent_at, datetime('now')) WHERE job_id = ? AND idx = ?").run(job.id, part.idx);
      if (!q('SELECT 1 FROM download_parts WHERE job_id = ? AND sent_at IS NULL').get(job.id)
        && q("UPDATE download_jobs SET status = 'done', completed_at = datetime('now') WHERE id = ? AND status = 'ready'").run(job.id).changes) onDone(get(job.id));
    });
    res.download(partPath(job.id, part.idx), part.name, (e) => { if (e && !res.headersSent) res.sendStatus(404); });
  }

  function cleanup() {
    for (const { id } of q("SELECT id FROM download_jobs WHERE status IN ('ready', 'done') AND expires_at <= datetime('now')").all()) {
      q("UPDATE download_jobs SET status = 'expired' WHERE id = ?").run(id);
    }
    const keep = new Set(q("SELECT id FROM download_jobs WHERE status IN ('preparing', 'ready', 'done')").all().map((j) => j.id));
    for (const name of fs.readdirSync(dir)) if (!keep.has(name)) fs.rmSync(jobDir(name), { recursive: true, force: true });
  }
  // 重启时没打完的包：标成失败，客户再点一次就会重新打包
  for (const { id } of q("SELECT id FROM download_jobs WHERE status = 'preparing'").all()) fail(id, '服务器重启，打包中断');
  cleanup(); setInterval(cleanup, 3600e3).unref();

  return { begin, get, view, send, fingerprint, partCount: (files) => split(files).length };
}
module.exports = { migrate, create };
