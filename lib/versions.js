// 文件版本：每次替换都留一版，旧文件不覆盖；精修靠内部编号对应原片，文件名只用来自动建议
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
      photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,             -- original | retouched
      version INTEGER NOT NULL,
      original_filename TEXT NOT NULL,
      stored TEXT NOT NULL,           -- 硬盘上的档名，每一版都不同
      width INTEGER, height INTEGER, bytes INTEGER,
      sha256 TEXT,                    -- 旧照片为 NULL，要比对时才计算
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE (photo_id, version)
    );
    CREATE INDEX IF NOT EXISTS deliverables_g ON deliverables (gallery_id);
  `);
  const cols = db.prepare('PRAGMA table_info(photos)').all().map((c) => c.name);
  if (!cols.includes('version')) db.exec('ALTER TABLE photos ADD COLUMN version INTEGER DEFAULT 1');
  if (!cols.includes('source_photo_id')) db.exec('ALTER TABLE photos ADD COLUMN source_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL');
  // auto 按文件名配对 | manual 摄影师指定 | none 确认没有对应原片 | NULL 还没配对
  if (!cols.includes('source_state')) db.exec('ALTER TABLE photos ADD COLUMN source_state TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS photos_source ON photos (source_photo_id); CREATE INDEX IF NOT EXISTS photos_g ON photos (gallery_id, set_name)');
  // 还没有版本记录的照片（升级前上传的，或退回旧版期间替换过的）补一笔
  db.exec(`
    BEGIN;
    INSERT INTO deliverables (gallery_id, photo_id, kind, version, original_filename, stored, width, height, bytes, created_at)
      SELECT p.gallery_id, p.id, p.set_name, COALESCE((SELECT MAX(version) FROM deliverables d WHERE d.photo_id = p.id), 0) + 1,
        p.filename, p.stored, p.width, p.height, p.size, p.created_at
      FROM photos p WHERE NOT EXISTS (SELECT 1 FROM deliverables d WHERE d.photo_id = p.id AND d.stored = p.stored);
    UPDATE photos SET version = (SELECT MAX(version) FROM deliverables d WHERE d.photo_id = photos.id AND d.stored = photos.stored)
      WHERE version IS NOT (SELECT MAX(version) FROM deliverables d WHERE d.photo_id = photos.id AND d.stored = photos.stored);
    COMMIT;
  `);
}

const stem = (name) => path.parse(name).name.toLowerCase().trim();
// 常见的导出后缀：-Edit、-Edit-Edit、-Enhanced-NR、(1)、精修……
const SUFFIX = /([-_ ]+(edit(ed)?|retouch(ed)?|enhanced|nr|sr|hdr|pano|ai|final|copy)|[-_ ]*(精修|调色|微调|副本)|\s*[(（]\d+[)）])$/i;
const strip = (s) => { for (let t; (t = s.replace(SUFFIX, '')) !== s && t; ) s = t; return s; };

// 从原片里找这张精修对应哪一张；不确定（没有或不止一张）就返回 null，交给摄影师决定
function match(filename, originals) {
  const s = stem(filename);
  const only = (list) => (list.length === 1 ? list[0] : null);
  const same = originals.filter((o) => stem(o.filename) === s);
  if (same.length) return only(same);
  // 原片名 + 任意后缀，取最长的；后面接的不能是字母数字，DSC10 不会配到 DSC101
  const starts = originals.filter((o) => { const t = stem(o.filename); return t && s.startsWith(t) && !/[a-z0-9]/.test(s[t.length]); });
  if (starts.length) { const len = Math.max(...starts.map((o) => stem(o.filename).length)); return only(starts.filter((o) => stem(o.filename).length === len)); }
  return only(originals.filter((o) => strip(stem(o.filename)) === strip(s)));
}

const hashFile = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
});

function create({ q }) {
  // 把还没配对的精修再配一次（上传原片之后也会跑）
  function link(gid) {
    const open = q("SELECT id, filename FROM photos WHERE gallery_id = ? AND set_name = 'retouched' AND source_photo_id IS NULL AND source_state IS NOT 'none'").all(gid);
    if (!open.length) return;
    const originals = q("SELECT id, filename FROM photos WHERE gallery_id = ? AND set_name = 'original' AND kind = 'photo'").all(gid);
    for (const p of open) {
      const o = match(p.filename, originals);
      if (o) q("UPDATE photos SET source_photo_id = ?, source_state = 'auto' WHERE id = ?").run(o.id, p.id);
    }
  }
  const of = (pid) => q('SELECT * FROM deliverables WHERE photo_id = ? ORDER BY version DESC').all(pid);
  // 加一版并设为目前使用的版本
  function add(p, f) {
    const { v } = q('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM deliverables WHERE photo_id = ?').get(p.id);
    q(`INSERT INTO deliverables (gallery_id, photo_id, kind, version, original_filename, stored, width, height, bytes, sha256, duration) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(p.gallery_id, p.id, p.set_name, v, f.filename, f.stored, f.width, f.height, f.bytes, f.sha256, f.duration ?? null);
    q('UPDATE photos SET filename = ?, stored = ?, width = ?, height = ?, size = ?, version = ?, duration = ? WHERE id = ?').run(f.filename, f.stored, f.width, f.height, f.bytes, v, f.duration ?? null, p.id);
    return v;
  }
  async function currentHash(p, file) {
    const d = q('SELECT id, sha256 FROM deliverables WHERE photo_id = ? AND stored = ? ORDER BY version DESC').get(p.id, p.stored);
    if (d?.sha256) return d.sha256;
    const h = await hashFile(file).catch(() => null);
    if (h && d) q('UPDATE deliverables SET sha256 = ? WHERE id = ?').run(h, d.id);
    return h;
  }
  return { link, of, add, currentHash };
}
module.exports = { migrate, create, match, hashFile };
