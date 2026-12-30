// 简易客户相册（Pixieset 替代）
// 运行：ADMIN_PASSWORD=你的密码 node server.js
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const cookieParser = require('cookie-parser');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const access = require('./lib/access');
const downloads = require('./lib/downloads');
const notify = require('./lib/notify');
const versions = require('./lib/versions');
const workflow = require('./lib/workflow');
const branding = require('./lib/brand');
const accounts = require('./lib/accounts');
const EN = require('./public/gallery-en.js');
const adminEn = require('./lib/admin-en.js');
const video = require('./lib/video');

// 读取同目录下的 .env（管理员密码等配置）
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  console.error('请设置管理员密码：ADMIN_PASSWORD=xxxx node server.js');
  process.exit(1);
}

fs.mkdirSync(path.join(DATA_DIR, 'photos'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'tmp'), { recursive: true });

// 持久化 cookie 签名密钥，重启后客户无需重新输入密码
const secretFile = path.join(DATA_DIR, 'secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));
const SECRET = process.env.SESSION_SECRET || fs.readFileSync(secretFile, 'utf8');

const db = new DatabaseSync(path.join(DATA_DIR, 'gallery.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS galleries (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT DEFAULT '',
    event_date TEXT DEFAULT '',
    password TEXT DEFAULT '',
    select_limit INTEGER DEFAULT 0,
    allow_download INTEGER DEFAULT 1,
    submitted_at TEXT,
    cover_photo_id INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    set_name TEXT NOT NULL CHECK (set_name IN ('original', 'retouched')),
    filename TEXT NOT NULL,
    stored TEXT NOT NULL,
    width INTEGER, height INTEGER, size INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS favorites (
    gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (gallery_id, photo_id)
  );
`);

// 相册设计选项（旧数据库自动补列）
const DESIGN = {
  cover_style: { default: 'center', values: ['center', 'left', 'split', 'frame', 'none'] },
  cover_focus: { default: '50% 50%' },
  grid_style: { default: 'justified', values: ['masonry', 'justified', 'square'] },
  thumb_size: { default: 'regular', values: ['small', 'regular', 'large'] },
  grid_spacing: { default: 'regular', values: ['regular', 'large'] },
  theme: { default: 'auto', values: ['auto', ...Object.keys(branding.THEMES)] }, // auto = 跟随品牌设置
  lang: { default: 'zh', values: ['zh', 'en'] },
};
const galleryCols = db.prepare('PRAGMA table_info(galleries)').all().map((c) => c.name);
for (const [col, { default: def }] of Object.entries(DESIGN)) {
  if (!galleryCols.includes(col)) db.exec(`ALTER TABLE galleries ADD COLUMN ${col} TEXT DEFAULT '${def}'`);
}
// 文件夹（只用于原片）：一张照片最多属于一个文件夹，删除文件夹后照片回到「未分类」
db.exec(`
  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER DEFAULT 0,
    hidden INTEGER DEFAULT 0
  );
`);
if (!db.prepare('PRAGMA table_info(photos)').all().some((c) => c.name === 'folder_id')) {
  db.exec('ALTER TABLE photos ADD COLUMN folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL');
}

// 是否为这个相册提供精修（关闭后客户页面不出现选片，也不显示精修照片）
if (!galleryCols.includes('offer_retouch')) db.exec('ALTER TABLE galleries ADD COLUMN offer_retouch INTEGER DEFAULT 1');

// 照片排序：taken = 拍摄时间，filename = 文件名，manual = 手动拖动
const SORT_MODES = ['taken', 'filename', 'manual'];
if (!galleryCols.includes('sort_mode')) db.exec("ALTER TABLE galleries ADD COLUMN sort_mode TEXT DEFAULT 'taken'");
const photoCols = db.prepare('PRAGMA table_info(photos)').all().map((c) => c.name);
// taken_at：EXIF 拍摄时间 'YYYY-MM-DD HH:MM:SS.mmm'；'' 表示读不到；NULL 表示还没读过
if (!photoCols.includes('taken_at')) db.exec('ALTER TABLE photos ADD COLUMN taken_at TEXT');
if (!photoCols.includes('sort_pos')) db.exec('ALTER TABLE photos ADD COLUMN sort_pos INTEGER');

// 从 EXIF 读拍摄时间（DateTimeOriginal + 毫秒 SubSecTimeOriginal）
function exifTakenAt(exif) {
  try {
    if (!exif) return '';
    let b = exif;
    if (b.toString('latin1', 0, 4) === 'Exif') b = b.subarray(6);
    const le = b.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const ifd = (off) => {
      const tags = new Map();
      const n = u16(off);
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
        if (type === 2) { // ASCII
          const at = count <= 4 ? e + 8 : u32(e + 8);
          tags.set(tag, b.toString('latin1', at, at + count).replace(/\0.*$/s, '').trim());
        } else if (type === 4) tags.set(tag, u32(e + 8));
      }
      return tags;
    };
    const ifd0 = ifd(u32(4));
    const exifOff = ifd0.get(0x8769);
    const ex = exifOff ? ifd(exifOff) : new Map();
    const dt = ex.get(0x9003) || ex.get(0x9004);
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(dt || '');
    if (!m || m[1] === '0000') return '';
    const sub = String(ex.get(0x9291) || '').replace(/\D/g, '').padEnd(3, '0').slice(0, 3);
    return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}.${sub}`;
  } catch { return ''; }
}

// ---------- 访问统计（不记 IP，只用随机访客代号；管理员自己的访问不计入）----------
db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    visitor TEXT NOT NULL,
    type TEXT NOT NULL,           -- visit 打开相册 | view 放大看照片 | download 单张下载 | zip 打包下载完成 | zip_start 开始打包 | zip_fail 打包失败
    photo_id INTEGER,
    detail TEXT DEFAULT '',
    device TEXT DEFAULT '',       -- mobile | desktop
    created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS events_g_time ON events (gallery_id, created_at);
  CREATE INDEX IF NOT EXISTS events_time ON events (created_at);
`);
const TZ = '+8 hours'; // 马来西亚 / 新加坡时间
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|curl|wget|python|headless/i;
// 同一访客 30 分钟内重复的同类事件只算一次（刷新页面、来回翻同一张照片不会灌水）
const DEDUPE = { visit: 30, view: 30, download: 1 };
function visitorOf(req, res) {
  let vid = req.cookies.vid;
  if (!/^[\w-]{16,32}$/.test(vid || '')) {
    vid = req.cookies.vid = crypto.randomBytes(12).toString('base64url');
    res.cookie('vid', vid, { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 * 365 });
  }
  return vid;
}
function track(req, res, gid, type, photoId = null, detail = '') {
  try {
    if (isAdmin(req)) return;
    const ua = req.get('user-agent') || '';
    if (!ua || BOT_RE.test(ua)) return;
    const vid = visitorOf(req, res);
    if (DEDUPE[type] && q(`SELECT 1 FROM events WHERE gallery_id = ? AND visitor = ? AND type = ? AND photo_id IS ?
        AND created_at > datetime('now', ?) LIMIT 1`).get(gid, vid, type, photoId, `-${DEDUPE[type]} minutes`)) return;
    const device = /Mobi|Android|iPhone|iPad|iPod/i.test(ua) ? 'mobile' : 'desktop';
    q('INSERT INTO events (gallery_id, visitor, type, photo_id, detail, device) VALUES (?, ?, ?, ?, ?, ?)')
      .run(gid, vid, type, photoId, String(detail).slice(0, 100), device);
  } catch (e) { console.error('统计失败', e.message); }
}
// 统计汇总：gid 为空 = 这个摄影师的全部相册
function statsFor(gid, days, aid) {
  const since = `-${days - 1} days`;
  const where = `created_at >= datetime(date('now', '${TZ}', ?), '-8 hours')` + (gid ? ' AND gallery_id = ?' : ' AND gallery_id IN (SELECT id FROM galleries WHERE account_id = ?)');
  const args = [since, gid || aid];
  const totals = q(`SELECT
      SUM(type = 'visit') AS visits, COUNT(DISTINCT visitor) AS visitors,
      SUM(type = 'view') AS views, SUM(type = 'download') AS downloads, SUM(type = 'zip') AS zips,
      COUNT(DISTINCT CASE WHEN device = 'mobile' THEN visitor END) AS mobile,
      COUNT(DISTINCT CASE WHEN device = 'desktop' THEN visitor END) AS desktop
    FROM events WHERE ${where}`).get(...args);
  for (const k in totals) totals[k] = totals[k] || 0;
  const rows = q(`SELECT date(created_at, '${TZ}') AS day,
      SUM(type = 'visit') AS visits, COUNT(DISTINCT visitor) AS visitors,
      SUM(type = 'view') AS views, SUM(type IN ('download', 'zip')) AS downloads
    FROM events WHERE ${where} GROUP BY day`).all(...args);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const daily = [];
  const today = q(`SELECT date('now', '${TZ}') AS d`).get().d;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    daily.push({ day, visits: 0, visitors: 0, views: 0, downloads: 0, ...byDay.get(day) });
  }
  return { days, totals, daily };
}
const localTime = (col) => `strftime('%Y-%m-%d %H:%M', ${col}, '${TZ}')`;

// ---------- 精修微调：客户对精修照片提出「需要微调」+ 备注 ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS revisions (
    gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    note TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    done_at TEXT,                 -- 摄影师重新上传同名精修图后自动记录
    PRIMARY KEY (gallery_id, photo_id)
  );
`);
if (!galleryCols.includes('revision_submitted_at')) db.exec('ALTER TABLE galleries ADD COLUMN revision_submitted_at TEXT');
access.migrate(db);
downloads.migrate(db);
notify.migrate(db);
versions.migrate(db);
const firstWorkflow = workflow.migrate(db);
branding.migrate(db);
accounts.migrate(db);
video.migrate(db);

// 图片网址带上版本号：同名照片替换后浏览器会重新下载，不会显示旧图
const ver = (p) => String(p.stored || '').slice(0, 8);

const validDesign = (f, v) => {
  if (f === 'cover_focus') return /^\d{1,3}(\.\d+)?% \d{1,3}(\.\d+)?%$/.test(v);
  return DESIGN[f].values.includes(v);
};

const q = (sql) => db.prepare(sql);
// 几个写入要么全部成功，要么全部不算
function tx(fn) {
  db.exec('BEGIN');
  try { const v = fn(); db.exec('COMMIT'); return v; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const vers = versions.create({ q });
const flow = workflow.create({ q });
const naturalSort = (a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' });
const galleryDir = (gid) => path.join(DATA_DIR, 'photos', gid);
// p 可以是照片，也可以是某一个旧版本
const SIZE_EXT = { thumb: '.jpg', web: '.jpg', anim: '.webp', play: '.mp4' }; // anim 动图 | play 网页播放用的影片
const SIZES = ['full', ...Object.keys(SIZE_EXT)];
const fileFor = (p, size) => path.join(galleryDir(p.gallery_id), size, p.stored + (SIZE_EXT[size] || path.extname(p.filename).toLowerCase()));
// 影片自成一组：不算原片，也不能选去精修
const groupOf = (p) => (p.kind === 'video' ? 'video' : p.set_name);
const isPhoto = (p) => p?.set_name === 'original' && p.kind === 'photo';
const foldersOf = (gid) => q('SELECT id, name, sort, hidden FROM folders WHERE gallery_id = ? ORDER BY sort, id').all(gid);
// 读不到拍摄时间的排在后面
const byTaken = (a, b) => (!a.taken_at - !b.taken_at) || (a.taken_at || '').localeCompare(b.taken_at || '');
const byPos = (a, b) => ((a.sort_pos ?? Infinity) - (b.sort_pos ?? Infinity)) || 0;
const COMPARE = {
  filename: naturalSort,
  taken: (a, b) => byTaken(a, b) || naturalSort(a, b),
  manual: (a, b) => byPos(a, b) || byTaken(a, b) || naturalSort(a, b), // 新上传还没排过的放最后
};
// 按文件夹顺序排，同一文件夹内按相册的排序方式；未分类排最后
function sortPhotos(photos, folders, mode = 'taken') {
  const rank = new Map(folders.map((f, i) => [f.id, i]));
  const r = (p) => rank.get(p.folder_id) ?? Infinity;
  const cmp = COMPARE[mode] || COMPARE.taken;
  return photos.sort((a, b) => (r(a) - r(b)) || cmp(a, b));
}
const isHiddenPhoto = (p) => !!p.folder_id && !!q('SELECT hidden FROM folders WHERE id = ?').get(p.folder_id)?.hidden;
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_').trim() || '_';
// 输对密码后的通行 cookie；重设密码后旧 cookie 自动失效
const passFor = (g) => crypto.createHmac('sha256', SECRET).update(g.id + ':' + g.password_hash).digest('hex').slice(0, 32);
// 相册密码另外加密存一份，摄影师忘了可以在后台看。钥匙在数据库外面，只拿到数据库解不开；
// 和哈希绑在一起：密码换过（包括退回旧版本时换的）就解不开，不会显示过时的密码
const pwKey = Buffer.from(crypto.hkdfSync('sha256', SECRET, '', 'gallery-password', 32));
function sealPw(gid, hash, plain) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', pwKey, iv).setAAD(Buffer.from(gid + ':' + hash));
  return Buffer.concat([iv, c.update(plain, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
function openPw(g) {
  if (!g.password_hash || !g.password_enc) return null;
  try {
    const b = Buffer.from(g.password_enc, 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', pwKey, b.subarray(0, 12)).setAAD(Buffer.from(g.id + ':' + g.password_hash));
    d.setAuthTag(b.subarray(-16));
    return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8');
  } catch { return null; }
}
const limits = access.limiter(q, SECRET);
// 选中的照片都有精修了 → 自动算「全部交付」
function checkDelivered(gid, notifyMe = true) {
  const g = q('SELECT * FROM galleries WHERE id = ?').get(gid);
  if (!g.submitted_at || g.delivered_at || !g.offer_retouch) return;
  const { n } = q('SELECT COUNT(*) AS n FROM favorites WHERE gallery_id = ?').get(gid);
  if (!n || flow.covered(gid) < n) return;
  const at = notifyMe ? access.NOW() : q("SELECT MAX(created_at) AS t FROM photos WHERE gallery_id = ? AND set_name = 'retouched'").get(gid).t;
  q('UPDATE galleries SET delivered_at = ?, selection_locked_at = COALESCE(selection_locked_at, ?) WHERE id = ?').run(at, at, gid);
  if (notifyMe) notices.add(gid, 'delivered', `delivered:${gid}:${crypto.randomUUID()}`, `${g.title}：精修已全部交付`, `客户选的 ${n} 张都有成片了，可以通知客户来看。`);
}

const accountOf = (gid) => q('SELECT * FROM accounts WHERE id = COALESCE((SELECT account_id FROM galleries WHERE id = ?), 1)').get(gid);
const notices = notify.create({ q, env: process.env, accountOf, toEnglish: adminEn.T });
const people = accounts.create({ q, setting: notices.setting, setSetting: notices.setSetting, adminPassword: ADMIN_PASSWORD, key: SECRET });
const { OWNER } = accounts;
// 站长沿用原来的位置，退回旧版本也看得到
const brandOf = (aid) => branding.create({ setting: notices.setting, setSetting: notices.setSetting,
  ...(aid === OWNER ? { dir: path.join(DATA_DIR, 'brand') } : { key: `brand:${aid}`, dir: path.join(DATA_DIR, 'brand', String(aid)), url: `/brand/${aid}/` }) });
// 客户连续修改备注时，每 10 分钟合并成一条
function noteNotice(req, what) {
  const g = req.gallery;
  if (req.actor.role !== 'owner') return;
  const slot = Math.floor(Date.now() / 600e3);
  const n = q("SELECT COUNT(DISTINCT photo_id) AS n FROM audit WHERE gallery_id = ? AND actor_role = 'owner' AND action = ? AND created_at >= datetime(?, 'unixepoch')")
    .get(g.id, what === '微调说明' ? 'revision_note' : 'note', slot * 600).n || 1;
  notices.add(g.id, 'note', `note:${g.id}:${what}:${slot}`, `${g.title}：客户写了${what}`, `${n} 张照片有新的${what}。`, 10);
}

const app = express();
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }); next(); });
app.use(express.json());
app.use(cookieParser(SECRET));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.get('/vendor/Sortable.min.js', (req, res) => res.sendFile(require.resolve('sortablejs/Sortable.min.js')));

const cookieOpts = { signed: true, httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 * 90 };

// ---------- 权限 ----------
// 目前登录的摄影师；没登录是 null
const me = (req) => (req.account !== undefined ? req.account : (req.account = people.session(req.cookies.sid)));
const owns = (req, g) => !!g && me(req)?.id === g.account_id;
// 「这个相册的摄影师」：登录了别的账号，看这个相册时就只是普通访客
const isAdmin = (req) => owns(req, req.gallery);
function requireAdmin(req, res, next) {
  if (!me(req)) return res.status(401).json({ error: '请先登录' });
  next();
}
// 别人的相册一律当作不存在
const myGallery = (req, gid) => q('SELECT * FROM galleries WHERE id = ? AND account_id = ?').get(String(gid ?? ''), req.account.id);
function loadGallery(req, res, next) {
  const g = myGallery(req, req.params.gid);
  if (!g) return res.status(404).json({ error: '相册不存在' });
  if (g.deleted_at) return res.status(410).json({ error: '相册在回收站里，请先恢复' });
  req.gallery = g;
  next();
}
// 客户端：网址里的 :gid 其实是链接 token。先认出是谁（主客户 / 亲友），再检查链接还能不能用
const ADMIN_ACTOR = { id: null, role: 'admin', name: '摄影师' };
function resolveLink(req) {
  const actor = q('SELECT * FROM gallery_actors WHERE token = ? AND revoked_at IS NULL').get(req.params.gid);
  const g = actor ? q('SELECT * FROM galleries WHERE id = ?').get(actor.gallery_id) : me(req) ? myGallery(req, req.params.gid) : null;
  const admin = owns(req, g);
  if (!g || g.deleted_at) return { problem: { status: 404, error: 'notfound', message: '链接无效或已经更换，请向摄影师要新的链接' } };
  if (admin) return { g, actor: ADMIN_ACTOR };
  // 摄影师的账号停用或注销后，客户的链接也跟着停
  if (people.byId(g.account_id)?.status !== 'active') return { g, problem: { status: 410, error: 'revoked', message: '这个链接已经停用，请联系摄影师' } };
  return { g, actor, problem: access.linkProblem(g) };
}
function loadClient(req, res, next) {
  const { g, actor, problem } = resolveLink(req);
  // 链接停用或过期时，让客户看得到怎么联系摄影师
  if (problem) return res.status(problem.status).json({ error: problem.message, code: problem.error, ...(g && actor ? { lang: g.lang, look: brandOf(g.account_id).look(g), brand: brandOf(g.account_id).view(g) } : {}) });
  req.gallery = g; req.actor = actor;
  // 首页的示范相册谁都能点进来玩，但不能改到里面的东西
  if (req.method !== 'GET' && !isAdmin(req) && !/\/(auth|view\/[^/]+|downloads)$/.test(req.path) && req.params.gid === people.platform().demo) return res.status(403).json({ error: '这是示范相册，改动不会保存' });
  next();
}
const hasAccess = (req, g) => owns(req, g) || !g.password_hash || req.signedCookies['g_' + g.id] === passFor(g);
function requireAccess(req, res, next) {
  if (!hasAccess(req, req.gallery)) return res.status(403).json({ error: 'password' });
  next();
}
// 只有主客户（和摄影师自己）能做的事
function requireOwner(req, res, next) {
  if (req.actor.role === 'guest') return res.status(403).json({ error: '亲友链接只能查看和推荐照片，最终选择由主客户决定' });
  next();
}
// 每一组照片能不能下载：亲友链接一律不能
const canDownload = (req, g, set) => isAdmin(req) ||
  (req.actor.role === 'owner' && !!{ retouched: g.allow_download_retouched, original: g.allow_download_original, video: g.allow_download_video }[set]);

// 操作记录
const deviceOf = (req) => (/Mobi|Android|iPhone|iPad|iPod/i.test(req.get('user-agent') || '') ? 'mobile' : 'desktop');
function audit(req, gid, action, { photo = null, before = null, after = null } = {}) {
  const a = req.actor || ADMIN_ACTOR;
  const text = (v) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));
  // 自动保存会连续写很多次：同一个人 10 分钟内改同一张的备注，合并成一笔
  if (/note$/.test(action)) {
    const last = q("SELECT id, action, actor_id FROM audit WHERE gallery_id = ? AND photo_id = ? AND created_at > datetime('now', '-10 minutes') ORDER BY id DESC LIMIT 1").get(gid, photo);
    if (last?.action === action && last.actor_id === a.id) { q('UPDATE audit SET after = ? WHERE id = ?').run(text(after), last.id); return; }
  }
  q('INSERT INTO audit (gallery_id, actor_id, actor_role, actor_name, action, photo_id, before, after, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(gid, a.id, a.role, a.name, action, photo, text(before), text(after), deviceOf(req));
}

// ---------- 页面 ----------
// Cloudflare 会让浏览器缓存 CSS 4 小时；给 CSS 和英文字典加上内容指纹，更新后客户立即拿到新样式
const stamp = (html, name) => html.replace(`"/${name}"`, `"/${name}?v=${crypto.createHash('md5').update(fs.readFileSync(path.join(__dirname, 'public', name))).digest('hex').slice(0, 8)}"`);
// 只有页面自己的脚本能执行：就算哪里漏了过滤，别人塞进来的代码也跑不起来
const csp = (html) => "script-src 'self'" + [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => ` 'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join('') + "; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";
const page = (name, toEnglish, head) => {
  const html = ['style.css', 'gallery-en.js'].reduce(stamp, fs.readFileSync(path.join(__dirname, 'public', name), 'utf8'));
  const english = toEnglish && toEnglish(html);
  const rules = csp(html), rulesEn = english && csp(english);
  return (req, res) => {
    const en = english && req.cookies.admin_lang === 'en';
    res.set({ 'Cache-Control': 'no-cache', Vary: 'Cookie', 'Content-Security-Policy': en ? rulesEn : rules }).type('html').send(en ? english : head ? html.replace('<title>Gallery</title>', () => head(req)) : html);
  };
};
// 链接贴到 WhatsApp、微信、iMessage 时的预览：新人名字和封面。
// 只放密码页本来就看得到的东西；失效的链接什么都不透露
const coverOf = (g) => q('SELECT * FROM photos WHERE id = ? AND gallery_id = ?').get(g.cover_photo_id, g.id) || q('SELECT * FROM photos WHERE gallery_id = ? ORDER BY id LIMIT 1').get(g.id);
const attr = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function shareHead(req) {
  const hide = '<meta name="robots" content="noindex">', { g, problem } = resolveLink(req);
  if (!g || problem) return '<title>Gallery</title>\n' + hide;
  const cover = coverOf(g), name = brandOf(g.account_id).view(g).name, url = `${req.protocol}://${req.get('host')}/g/${encodeURIComponent(req.params.gid)}`;
  const tags = [['og:type', 'website'], ['og:title', g.title], ['og:description', [g.event_date, name].filter(Boolean).join(' · ')], ['og:site_name', name], ['og:url', url],
    ...(cover ? [['og:image', `${url}/cover.jpg?v=${shareKey(g, cover)}`], ['og:image:width', 1200], ['og:image:height', 630]] : [])];
  return `<title>${attr(g.title)}</title>\n${hide}\n<meta name="twitter:card" content="summary_large_image">\n` + tags.filter(([, v]) => v).map(([k, v]) => `<meta property="${k}" content="${attr(v)}">`).join('\n');
}
const shareKey = (g, p) => crypto.createHash('md5').update(p.stored + (g.cover_focus || '')).digest('hex').slice(0, 10);
const shareImages = new Map(); // 最近用到的预览图，留在内存里就够
app.get('/admin', page('admin.html', adminEn.page));
app.get('/g/:gid', page('gallery.html', null, shareHead));
app.get('/g/:gid/cover.jpg', loadClient, async (req, res) => {
  const g = req.gallery, p = coverOf(g); if (!p) return res.sendStatus(404);
  const key = shareKey(g, p);
  try {
    let img = shareImages.get(key);
    if (!img) {
      // 按摄影师设的焦点裁成横图；WhatsApp 不显示太大的预览图，所以压小
      const W = 1200, H = 630, src = await sharp(fileFor(p, 'web')).metadata(), k = Math.max(W / src.width, H / src.height), w = Math.max(W, Math.round(src.width * k)), h = Math.max(H, Math.round(src.height * k));
      const [fx, fy] = (g.cover_focus || '50% 50%').split(' ').map((v) => Math.min(100, parseFloat(v)) / 100);
      const cut = sharp(fileFor(p, 'web')).resize(w, h, { fit: 'fill' }).extract({ left: Math.round((w - W) * fx), top: Math.round((h - H) * fy), width: W, height: H });
      for (const quality of [78, 60, 42]) { img = await cut.clone().jpeg({ quality, mozjpeg: true }).toBuffer(); if (img.length < 280e3) break; }
      shareImages.set(key, img); if (shareImages.size > 40) shareImages.delete(shareImages.keys().next().value);
    }
    res.set('Cache-Control', 'private, max-age=86400').type('jpg').send(img);
  } catch { res.sendStatus(404); }
});

// ---------- 管理员 ----------
require('./lib/account-routes')({ app, q, people, notices, limits, requireAdmin, me, DATA_DIR });

app.get('/api/admin/galleries', requireAdmin, (req, res) => {
  const rows = q(`
    SELECT g.*,
      (SELECT COUNT(*) FROM photos p WHERE p.gallery_id = g.id AND p.set_name = 'original' AND p.kind <> 'video') AS original_count,
      (SELECT COUNT(*) FROM photos p WHERE p.gallery_id = g.id AND p.kind = 'video') AS video_count,
      (SELECT COUNT(*) FROM photos p WHERE p.gallery_id = g.id AND p.set_name = 'retouched') AS retouched_count,
      COALESCE(g.cover_photo_id, (SELECT id FROM photos p WHERE p.gallery_id = g.id ORDER BY id LIMIT 1)) AS cover_id
    FROM galleries g WHERE g.account_id = ? ORDER BY g.created_at DESC, g.rowid DESC`).all(req.account.id);
  res.json(rows.map((g) => ({ ...adminGallery(g), ...flow.summary(g) })));
});

// 给后台用的相册资料：不含密码和密码哈希
function adminGallery({ password, password_hash, password_enc, link_before_delete, account_id, ...g }) {
  return { ...g, has_password: !!password_hash, link_problem: access.linkProblem({ ...g, password_hash })?.error || null };
}
const randomPin = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
async function setPassword(gid, pw) {
  const plain = String(pw || '').trim(), hash = plain ? await access.hashPassword(plain) : '';
  q('UPDATE galleries SET password_hash = ?, password = ?, password_enc = ? WHERE id = ?')
    .run(hash, plain ? 'locked-' + access.newToken() : '', plain ? sealPw(gid, hash, plain) : '', gid);
  q('DELETE FROM auth_attempts WHERE scope = ?').run('g:' + gid);
}
const validDays = (d) => [30, 60, 90, 180, 365].includes(Number(d));

// 这些会显示在客户页面，格式不对的一律改正
function tidy(b) {
  const out = {};
  for (const f of ['title', 'subtitle']) if (f in b) out[f] = String(b[f] ?? '').trim().slice(0, 200);
  if ('event_date' in b) out.event_date = /^\d{4}-\d\d-\d\d$/.test(b.event_date) ? b.event_date : '';
  if ('select_limit' in b) out.select_limit = Math.min(Math.max(Math.trunc(Number(b.select_limit)) || 0, 0), 100000);
  return out;
}
app.post('/api/admin/galleries', requireAdmin, async (req, res) => {
  const { password = '', select_limit = 0, days = 90 } = req.body;
  const { title, subtitle = '', event_date = '' } = tidy(req.body);
  if (!title) return res.status(400).json({ error: '请填写标题' });
  const id = crypto.randomBytes(6).toString('base64url');
  const lang = DESIGN.lang.values.includes(req.body.lang) ? req.body.lang : brandOf(req.account.id).get().lang;
  q(`INSERT INTO galleries (id, title, subtitle, event_date, select_limit, expires_at, lang, account_id) VALUES (?, ?, ?, ?, ?, datetime('now', ?), ?, ?)`)
    .run(id, title, subtitle, event_date, tidy({ select_limit }).select_limit, validDays(days) ? `+${Number(days)} days` : null, lang, req.account.id);
  if (password) await setPassword(id, password);
  q("INSERT INTO gallery_actors (gallery_id, role, name, token) VALUES (?, 'owner', '主客户', ?)").run(id, access.newToken());
  audit(req, id, 'gallery_create');
  res.json({ id });
});

// ---------- 品牌设置 ----------
const adminBrand = (req, b) => ({ ...b, logo: b.logo ? brandOf(req.account.id).url + b.logo : '' });
app.get('/api/admin/brand', requireAdmin, (req, res) => res.json(adminBrand(req, brandOf(req.account.id).get())));
app.put('/api/admin/brand', requireAdmin, (req, res) => {
  const { error, out } = branding.clean(req.body || {});
  if (error) return res.status(400).json({ error });
  res.json(adminBrand(req, brandOf(req.account.id).save(out)));
});
const logoUpload = multer({ dest: path.join(DATA_DIR, 'tmp'), limits: { fileSize: 10 * 1024 * 1024 } }).single('file');
app.post('/api/admin/brand/logo', requireAdmin, (req, res) => logoUpload(req, res, async (e) => {
  if (e || !req.file) return res.status(400).json({ error: e?.code === 'LIMIT_FILE_SIZE' ? 'Logo 不能超过 10 MB' : '没有文件' });
  try { res.json(adminBrand(req, await brandOf(req.account.id).setLogo(req.file.path))); }
  catch { res.status(400).json({ error: '读不懂这个图片，请用 PNG、JPG、WebP 或 SVG' }); }
  finally { fs.rmSync(req.file.path, { force: true }); }
}));
app.delete('/api/admin/brand/logo', requireAdmin, (req, res) => res.json(adminBrand(req, brandOf(req.account.id).clearLogo())));
app.get(['/brand/:name', '/brand/:aid/:name'], (req, res) => {
  if (req.params.aid && !/^[1-9]\d{0,9}$/.test(req.params.aid)) return res.sendStatus(404);
  const b = brandOf(Number(req.params.aid || OWNER)), { logo } = b.get();
  if (!logo || req.params.name !== logo) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=31536000, immutable').sendFile(b.file(logo));
});

// ---------- 跨相册搜索照片：文件名、文件夹、客户备注 ----------
app.get('/api/admin/search', requireAdmin, (req, res) => {
  const words = String(req.query.q || '').trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5);
  if (words.join('').length < 2) return res.json({ list: [], more: false });
  const like = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
  const hay = "p.filename || ' ' || COALESCE(d.name, '') || ' ' || COALESCE(f.note, '') || ' ' || COALESCE(r.note, '')";
  const list = q(`SELECT p.id, p.filename, CASE p.kind WHEN 'video' THEN 'video' ELSE p.set_name END AS set_name, p.gallery_id, g.title, g.event_date, d.name AS folder, COALESCE(NULLIF(f.note, ''), r.note, '') AS note, substr(p.stored, 1, 8) AS v
    FROM photos p JOIN galleries g ON g.id = p.gallery_id AND g.deleted_at IS NULL
    LEFT JOIN folders d ON d.id = p.folder_id LEFT JOIN favorites f ON f.photo_id = p.id LEFT JOIN revisions r ON r.photo_id = p.id
    WHERE g.account_id = ? AND ${words.map(() => `(${hay}) LIKE ? ESCAPE '\\'`).join(' AND ')}
    ORDER BY g.created_at DESC, p.filename LIMIT 61`).all(req.account.id, ...like);
  res.json({ list: list.slice(0, 60), more: list.length > 60 });
});

// ---------- 通知 ----------
const MINE = `COALESCE((SELECT account_id FROM galleries g WHERE g.id = notifications.gallery_id), ${OWNER}) = ?`;
app.get('/api/admin/notifications', requireAdmin, (req, res) => {
  res.json({
    unread: q('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL AND ' + MINE).get(req.account.id).n,
    list: q(`SELECT id, gallery_id, type, title, body, ${localTime('created_at')} AS time, read_at, email_status, email_error FROM notifications WHERE ${MINE} ORDER BY read_at IS NOT NULL, id DESC LIMIT 50`).all(req.account.id),
  });
});
app.post('/api/admin/notifications/read', requireAdmin, (req, res) => {
  if (req.body.id) q("UPDATE notifications SET read_at = datetime('now') WHERE id = ? AND read_at IS NULL AND " + MINE).run(Number(req.body.id) || 0, req.account.id);
  else q("UPDATE notifications SET read_at = datetime('now') WHERE read_at IS NULL AND " + MINE).run(req.account.id);
  res.json({ ok: true });
});
app.get('/api/admin/settings', requireAdmin, (req, res) => res.json({ notify_emails: notices.recipients(req.account).join(', '), smtp_ready: notices.ready, own_email: req.account.id === OWNER ? null : req.account.email }));
app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const list = String(req.body.notify_emails || '').split(/[\s,;，；]+/).filter(Boolean);
  const bad = list.find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  if (bad || list.length > 10) return res.status(400).json({ error: bad ? `邮箱格式不对：${bad}` : '最多 10 个邮箱' });
  // 摄影师只能寄给自己，不然会变成帮人乱寄邮件的工具
  if (req.account.id !== OWNER && list.some((x) => x.toLowerCase() !== req.account.email)) return res.status(400).json({ error: '通知只能寄到你注册的邮箱' });
  notices.setRecipients(req.account.id, list);
  if (req.account.id === OWNER) notices.setSetting('site_url', `${req.protocol}://${req.get('host')}`); // 邮件里的后台链接
  res.json({ ok: true });
});
app.post('/api/admin/settings/test-email', requireAdmin, async (req, res) => {
  if (!notices.ready) return res.status(400).json({ error: '服务器还没有设置发信邮箱' });
  if (!notices.recipients(req.account).length) return res.status(400).json({ error: '请先填写并保存收件邮箱' });
  if (limits.tooMany(req, 'test-email', 5)) return res.status(429).json({ error: '太频繁了，请一小时后再试' });
  try { await notices.test(req.account); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ error: '发送失败：' + e.message }); }
});

// ---------- 分享链接 ----------
app.post('/api/admin/galleries/:gid/password', requireAdmin, loadGallery, async (req, res) => {
  const pw = req.body.generate ? randomPin() : String(req.body.password || '').trim();
  if (pw && pw.length < 4) return res.status(400).json({ error: '密码至少 4 位' });
  await setPassword(req.gallery.id, pw);
  audit(req, req.gallery.id, pw ? 'password_set' : 'password_clear');
  res.json({ password: pw });
});
// 相册资料里不带密码，要看才另外拿；null = 这个版本之前设的，还不知道
app.get('/api/admin/galleries/:gid/password', requireAdmin, loadGallery, (req, res) => res.set('Cache-Control', 'no-store').json({ password: openPw(req.gallery) }));
app.post('/api/admin/galleries/:gid/link', requireAdmin, loadGallery, (req, res) => {
  const g = req.gallery, { action } = req.body;
  if (action === 'revoke') q('UPDATE galleries SET link_enabled = 0, revoked_at = ? WHERE id = ?').run(access.NOW(), g.id);
  else if (action === 'restore') q('UPDATE galleries SET link_enabled = 1, revoked_at = NULL WHERE id = ?').run(g.id);
  else if (action === 'expire') {
    if (req.body.days != null && !validDays(req.body.days)) return res.status(400).json({ error: '无效的天数' });
    // 从今天起算；NULL = 永久
    q("UPDATE galleries SET expires_at = datetime('now', ?) WHERE id = ?").run(req.body.days == null ? null : `+${Number(req.body.days)} days`, g.id);
  } else return res.status(400).json({ error: '无效的操作' });
  const now = q('SELECT expires_at, revoked_at FROM galleries WHERE id = ?').get(g.id);
  audit(req, g.id, 'link_' + action, { before: { expires_at: g.expires_at, revoked_at: g.revoked_at }, after: now });
  res.json(now);
});
app.post('/api/admin/galleries/:gid/actors', requireAdmin, loadGallery, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 20) || '亲友';
  q("INSERT INTO gallery_actors (gallery_id, role, name, token) VALUES (?, 'guest', ?, ?)").run(req.gallery.id, name, access.newToken());
  audit(req, req.gallery.id, 'actor_add', { after: name });
  res.json({ ok: true });
});
app.post('/api/admin/actors/:aid/:op', requireAdmin, (req, res) => {
  const a = q('SELECT * FROM gallery_actors WHERE id = ? AND revoked_at IS NULL').get(req.params.aid);
  if (!a || !myGallery(req, a.gallery_id)) return res.status(404).json({ error: '链接不存在' });
  if (req.params.op === 'regenerate') q('UPDATE gallery_actors SET token = ? WHERE id = ?').run(access.newToken(), a.id);
  else if (req.params.op === 'remove' && a.role === 'guest') q('UPDATE gallery_actors SET revoked_at = ?, token = ? WHERE id = ?').run(access.NOW(), access.newToken(), a.id);
  else return res.status(400).json({ error: '无效的操作' });
  audit(req, a.gallery_id, 'actor_' + req.params.op, { after: a.name });
  res.json({ ok: true });
});

app.get('/api/admin/galleries/:gid', requireAdmin, loadGallery, (req, res) => {
  const folders = foldersOf(req.gallery.id);
  const photos = sortPhotos(q('SELECT id, set_name, filename, width, height, size, folder_id, taken_at, sort_pos, stored, version, source_photo_id, source_state, kind, duration FROM photos WHERE gallery_id = ?').all(req.gallery.id), folders, req.gallery.sort_mode)
    .map(({ stored, ...p }) => ({ ...p, set_name: groupOf(p), v: ver({ stored }) }));
  const favorites = q('SELECT photo_id, note, created_at FROM favorites WHERE gallery_id = ?').all(req.gallery.id);
  const actors = q('SELECT id, role, name, token FROM gallery_actors WHERE gallery_id = ? AND revoked_at IS NULL ORDER BY role DESC, id').all(req.gallery.id);
  const suggestions = suggestionsOf(req.gallery.id);
  const revisions = q('SELECT photo_id, note, created_at, done_at, status, version, resolved_version FROM revisions WHERE gallery_id = ?').all(req.gallery.id);
  res.json({ gallery: { ...adminGallery(req.gallery), ...flow.summary(req.gallery) }, photos, videos: videos.list(req.gallery.id), favorites, folders, revisions, actors, suggestions,
    messages: flow.messages(req.gallery.id, localTime), rounds: flow.rounds(req.gallery.id) });
});

// ---------- 统计 ----------
const statDays = (req) => [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const days = statDays(req);
  const s = statsFor(null, days, req.account.id);
  s.galleries = q(`SELECT g.id, g.title, g.event_date,
      COALESCE(SUM(e.type = 'visit'), 0) AS visits, COUNT(DISTINCT e.visitor) AS visitors,
      COALESCE(SUM(e.type = 'view'), 0) AS views, COALESCE(SUM(e.type IN ('download', 'zip')), 0) AS downloads,
      (SELECT ${localTime('MAX(created_at)')} FROM events x WHERE x.gallery_id = g.id) AS last_visit
    FROM galleries g LEFT JOIN events e ON e.gallery_id = g.id
      AND e.created_at >= datetime(date('now', '${TZ}', ?), '-8 hours')
    WHERE g.deleted_at IS NULL AND g.account_id = ? GROUP BY g.id ORDER BY visits DESC, last_visit DESC`).all(`-${days - 1} days`, req.account.id);
  s.since = q(`SELECT ${localTime('MIN(created_at)')} AS t FROM events WHERE gallery_id IN (SELECT id FROM galleries WHERE account_id = ?)`).get(req.account.id).t;
  res.json(s);
});
app.get('/api/admin/galleries/:gid/stats', requireAdmin, loadGallery, (req, res) => {
  const gid = req.gallery.id;
  const s = statsFor(gid, statDays(req));
  Object.assign(s, q(`SELECT ${localTime('MIN(created_at)')} AS first_visit, ${localTime('MAX(created_at)')} AS last_visit,
      COUNT(*) AS all_events FROM events WHERE gallery_id = ?`).get(gid));
  s.all_visits = q("SELECT COUNT(*) AS n FROM events WHERE gallery_id = ? AND type = 'visit'").get(gid).n;
  s.all_visitors = q('SELECT COUNT(DISTINCT visitor) AS n FROM events WHERE gallery_id = ?').get(gid).n;
  s.top_photos = q(`SELECT p.id, p.filename, COUNT(*) AS views,
      (SELECT COUNT(*) FROM events d WHERE d.photo_id = p.id AND d.type = 'download') AS downloads
    FROM events e JOIN photos p ON p.id = e.photo_id
    WHERE e.gallery_id = ? AND e.type = 'view' GROUP BY p.id ORDER BY views DESC, downloads DESC LIMIT 12`).all(gid);
  s.jobs = q(`SELECT ${localTime('j.created_at')} AS time, j.actor_name, j.device, j.label, j.file_count, j.total_bytes, j.status, j.error, j.clicks,
      ${localTime('j.completed_at')} AS done, (SELECT COUNT(*) FROM download_parts x WHERE x.job_id = j.id) AS parts,
      (SELECT COUNT(*) FROM download_parts x WHERE x.job_id = j.id AND x.sent_at IS NOT NULL) AS sent,
      (SELECT COALESCE(SUM(interrupted), 0) FROM download_parts x WHERE x.job_id = j.id) AS interrupted
    FROM download_jobs j WHERE j.gallery_id = ? AND j.actor_role <> 'admin' ORDER BY j.created_at DESC LIMIT 50`).all(gid);
  // 操作、看照片、下载放在同一条时间线
  s.audit = q(`SELECT ${localTime('t.at')} AS time, t.actor_role, t.actor_name, t.action, t.before, t.after, t.device, p.filename FROM (
      SELECT created_at AS at, id, actor_role, actor_name, action, before, after, device, photo_id FROM audit WHERE gallery_id = ?1
      UNION ALL SELECT created_at, id, 'visitor', '访客', 'ev_' || type, NULL, detail, device, photo_id FROM events WHERE gallery_id = ?1
    ) t LEFT JOIN photos p ON p.id = t.photo_id ORDER BY t.at DESC, t.id DESC LIMIT 300`).all(gid);
  s.recent = q(`SELECT ${localTime('e.created_at')} AS time, e.type, e.detail, e.device, p.filename
    FROM events e LEFT JOIN photos p ON p.id = e.photo_id
    WHERE e.gallery_id = ? AND e.type IN ('visit', 'zip', 'zip_start', 'zip_fail', 'download') ORDER BY e.created_at DESC, e.id DESC LIMIT 30`).all(gid);
  res.json(s);
});

// ---------- 选片、微调、备注的处理 ----------
function unlockSelection(req) {
  const g = req.gallery;
  if (!g.submitted_at) return;
  flow.close(g.id, 'selection');
  q("UPDATE galleries SET submitted_at = NULL, selection_locked_at = NULL, change_requested_at = NULL, change_request_note = '' WHERE id = ?").run(g.id);
  audit(req, g.id, 'selection_unlock', { before: { submitted_at: g.submitted_at } });
}
app.post('/api/admin/galleries/:gid/selection/:op', requireAdmin, loadGallery, (req, res) => {
  const g = req.gallery, { op } = req.params;
  if (!g.submitted_at) return res.status(409).json({ error: '客户还没有提交选片' });
  if (op === 'lock') {
    q("UPDATE galleries SET selection_locked_at = COALESCE(selection_locked_at, datetime('now')), change_requested_at = NULL, change_request_note = '' WHERE id = ?").run(g.id);
    q("UPDATE messages SET read_at = datetime('now') WHERE gallery_id = ? AND kind = 'selection' AND read_at IS NULL").run(g.id);
    audit(req, g.id, 'selection_lock');
    checkDelivered(g.id);
  } else if (op === 'unlock') unlockSelection(req);
  else if (op === 'refuse') { q("UPDATE galleries SET change_requested_at = NULL, change_request_note = '' WHERE id = ?").run(g.id); audit(req, g.id, 'change_refuse'); }
  else return res.status(400).json({ error: '无效的操作' });
  res.json({ ok: true });
});
app.post('/api/admin/galleries/:gid/delivered', requireAdmin, loadGallery, (req, res) => {
  if (req.body.on && !q("SELECT 1 FROM photos WHERE gallery_id = ? AND set_name = 'retouched'").get(req.gallery.id)) return res.status(409).json({ error: '还没有上传精修' });
  q('UPDATE galleries SET delivered_at = ? WHERE id = ?').run(req.body.on ? access.NOW() : null, req.gallery.id);
  audit(req, req.gallery.id, req.body.on ? 'delivered' : 'undelivered');
  res.json({ ok: true });
});
// 摄影师回复某张照片的备注
const photoIn = (gid, id) => q('SELECT * FROM photos WHERE id = ? AND gallery_id = ?').get(Number(id) || 0, gid);
const textOf = (v) => String(v || '').trim().slice(0, 1000);
app.post('/api/admin/galleries/:gid/messages', requireAdmin, loadGallery, (req, res) => {
  const p = photoIn(req.gallery.id, req.body.photo_id), body = textOf(req.body.body);
  if (!p || !body) return res.status(400).json({ error: '请写下回复内容' });
  const kind = p.set_name === 'retouched' ? 'tweak' : 'selection';
  flow.message(req.gallery.id, p.id, kind, 'admin', '摄影师', body, p.version);
  q("UPDATE messages SET read_at = datetime('now') WHERE photo_id = ? AND read_at IS NULL").run(p.id);
  audit(req, req.gallery.id, 'reply', { photo: p.id, after: body });
  res.json({ ok: true });
});
app.post('/api/admin/galleries/:gid/messages/read', requireAdmin, loadGallery, (req, res) => {
  q("UPDATE messages SET read_at = datetime('now') WHERE gallery_id = ? AND read_at IS NULL").run(req.gallery.id);
  res.json({ ok: true });
});
// 微调：解锁让客户继续修改 / 归档本轮并开始下一轮
app.post('/api/admin/galleries/:gid/revisions/unlock', requireAdmin, loadGallery, (req, res) => {
  flow.close(req.gallery.id, 'tweak');
  q('UPDATE galleries SET revision_submitted_at = NULL WHERE id = ?').run(req.gallery.id);
  audit(req, req.gallery.id, 'revision_unlock');
  res.json({ ok: true });
});
app.post('/api/admin/galleries/:gid/revisions/reset', requireAdmin, loadGallery, (req, res) => {
  tx(() => {
    audit(req, req.gallery.id, 'revision_reset', { before: q('SELECT photo_id, note, status FROM revisions WHERE gallery_id = ?').all(req.gallery.id) });
    flow.archiveTweaks(req.gallery.id);
    q('UPDATE galleries SET revision_submitted_at = NULL WHERE id = ?').run(req.gallery.id);
  });
  res.json({ ok: true });
});
// 这一轮全部处理完：自动解锁，客户可以确认或再提下一轮
function finishTweaks(gid) {
  if (q('SELECT 1 FROM revisions WHERE gallery_id = ? AND done_at IS NULL').get(gid)) return;
  flow.close(gid, 'tweak');
  q('UPDATE galleries SET revision_submitted_at = NULL WHERE id = ?').run(gid);
}
app.post('/api/admin/galleries/:gid/revisions/:pid', requireAdmin, loadGallery, (req, res) => {
  const gid = req.gallery.id, { status } = req.body, body = textOf(req.body.body);
  const r = q('SELECT r.*, p.version AS now FROM revisions r JOIN photos p ON p.id = r.photo_id WHERE r.gallery_id = ? AND r.photo_id = ?').get(gid, Number(req.params.pid) || 0);
  if (!r) return res.status(404).json({ error: '找不到这个微调' });
  if (!['open', 'working', 'updated', 'declined'].includes(status)) return res.status(400).json({ error: '无效的状态' });
  if (status === 'declined' && !body) return res.status(400).json({ error: '请告诉客户为什么没办法处理' });
  tx(() => {
    const done = status === 'updated' || status === 'declined';
    q("UPDATE revisions SET status = ?, done_at = CASE WHEN ? THEN datetime('now') END, resolved_version = ? WHERE gallery_id = ? AND photo_id = ?").run(status, done ? 1 : 0, done ? r.now : null, gid, r.photo_id);
    if (body) flow.message(gid, r.photo_id, 'tweak', 'admin', '摄影师', body, r.now);
    q("UPDATE messages SET read_at = datetime('now') WHERE photo_id = ? AND read_at IS NULL").run(r.photo_id);
    audit(req, gid, 'revision_status', { photo: r.photo_id, before: r.status, after: status });
    finishTweaks(gid);
  });
  res.json({ ok: true });
});

// ---------- 文件夹 ----------
app.post('/api/admin/galleries/:gid/folders', requireAdmin, loadGallery, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: '请填写文件夹名称' });
  const { m } = q('SELECT COALESCE(MAX(sort), -1) AS m FROM folders WHERE gallery_id = ?').get(req.gallery.id);
  const info = q('INSERT INTO folders (gallery_id, name, sort) VALUES (?, ?, ?)').run(req.gallery.id, name, m + 1);
  res.json({ id: Number(info.lastInsertRowid) });
});

app.patch('/api/admin/folders/:fid', requireAdmin, (req, res) => {
  const f = q('SELECT * FROM folders WHERE id = ?').get(req.params.fid);
  if (!f || !myGallery(req, f.gallery_id)) return res.status(404).json({ error: '文件夹不存在' });
  if ('name' in req.body) {
    const name = String(req.body.name || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: '请填写文件夹名称' });
    q('UPDATE folders SET name = ? WHERE id = ?').run(name, f.id);
  }
  if ('hidden' in req.body) q('UPDATE folders SET hidden = ? WHERE id = ?').run(req.body.hidden ? 1 : 0, f.id);
  res.json({ ok: true });
});

app.delete('/api/admin/folders/:fid', requireAdmin, (req, res) => {
  q('DELETE FROM folders WHERE id = ? AND gallery_id IN (SELECT id FROM galleries WHERE account_id = ?)').run(req.params.fid, req.account.id); // 照片的 folder_id 自动变为 NULL
  res.json({ ok: true });
});

app.put('/api/admin/galleries/:gid/folders/order', requireAdmin, loadGallery, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  const set = q('UPDATE folders SET sort = ? WHERE id = ? AND gallery_id = ?');
  ids.forEach((id, i) => set.run(i, id, req.gallery.id));
  res.json({ ok: true });
});

// 手动排序：ids 为某一组照片（原片或精修）排好的顺序
app.put('/api/admin/galleries/:gid/photos/order', requireAdmin, loadGallery, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
  const set = q('UPDATE photos SET sort_pos = ? WHERE id = ? AND gallery_id = ?');
  db.exec('BEGIN');
  try { ids.forEach((id, i) => set.run(i, id, req.gallery.id)); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  q("UPDATE galleries SET sort_mode = 'manual' WHERE id = ?").run(req.gallery.id);
  res.json({ ok: true });
});

// 批量移动照片到某个文件夹（folder_id 为 null 表示未分类）
app.post('/api/admin/galleries/:gid/photos/move', requireAdmin, loadGallery, (req, res) => {
  const fid = req.body.folder_id == null ? null : Number(req.body.folder_id);
  if (fid !== null && !q('SELECT 1 FROM folders WHERE id = ? AND gallery_id = ?').get(fid, req.gallery.id)) {
    return res.status(400).json({ error: '文件夹不存在' });
  }
  const ids = Array.isArray(req.body.photo_ids) ? req.body.photo_ids : [];
  const move = q("UPDATE photos SET folder_id = ? WHERE id = ? AND gallery_id = ? AND set_name = 'original' AND kind <> 'video'");
  for (const id of ids) move.run(fid, id, req.gallery.id);
  res.json({ ok: true, moved: ids.length });
});

app.patch('/api/admin/galleries/:gid', requireAdmin, loadGallery, (req, res) => {
  const flags = ['allow_view', 'allow_download_original', 'allow_download_retouched', 'allow_download_video', 'allow_select', 'offer_retouch'];
  const fields = ['title', 'subtitle', 'event_date', 'select_limit', 'cover_photo_id', 'welcome', 'story'];
  for (const [f, max] of [['welcome', 500], ['story', 5000]]) if (f in req.body && (typeof req.body[f] !== 'string' || req.body[f].length > max)) return res.status(400).json({ error: `${f === 'welcome' ? '欢迎文字' : '拍摄故事'}最多 ${max} 字` });
  if ('submitted_at' in req.body && !req.body.submitted_at) unlockSelection(req);
  const before = {}, after = {};
  const text = tidy(req.body);
  if ('title' in text && !text.title) return res.status(400).json({ error: '请填写标题' });
  if ('cover_photo_id' in req.body) text.cover_photo_id = photoIn(req.gallery.id, req.body.cover_photo_id)?.id ?? null;
  for (const f of [...fields, ...flags]) {
    if (!(f in req.body)) continue;
    const v = flags.includes(f) ? (Number(req.body[f]) ? 1 : 0) : f in text ? text[f] : req.body[f];
    if (v === req.gallery[f]) continue;
    before[f] = req.gallery[f]; after[f] = v;
    q(`UPDATE galleries SET ${f} = ? WHERE id = ?`).run(v, req.gallery.id);
  }
  // 旧栏位跟着更新，退回旧版本时下载开关不会突然变宽松
  q('UPDATE galleries SET allow_download = allow_download_original AND allow_download_retouched WHERE id = ?').run(req.gallery.id);
  if (Object.keys(after).length) audit(req, req.gallery.id, 'settings', { before, after });
  if ('sort_mode' in req.body) {
    if (!SORT_MODES.includes(req.body.sort_mode)) return res.status(400).json({ error: '无效的排序方式' });
    q('UPDATE galleries SET sort_mode = ? WHERE id = ?').run(req.body.sort_mode, req.gallery.id);
  }
  for (const f of Object.keys(DESIGN)) {
    if (!(f in req.body)) continue;
    if (!validDesign(f, req.body[f])) return res.status(400).json({ error: `无效的设置：${f}` });
    q(`UPDATE galleries SET ${f} = ? WHERE id = ?`).run(req.body[f], req.gallery.id);
  }
  res.json(adminGallery(q('SELECT * FROM galleries WHERE id = ?').get(req.gallery.id)));
});

// 归档只是收起来，客户的链接照常能用
app.post('/api/admin/galleries/:gid/archive', requireAdmin, loadGallery, (req, res) => {
  q('UPDATE galleries SET archived_at = ? WHERE id = ?').run(req.body.on ? access.NOW() : null, req.gallery.id);
  audit(req, req.gallery.id, req.body.on ? 'archive' : 'unarchive');
  res.json({ ok: true });
});
// 删除 = 放进回收站 30 天。同时关掉链接，这样退回旧版本也不会重新公开
const TRASH_DAYS = 30;
app.delete('/api/admin/galleries/:gid', requireAdmin, loadGallery, (req, res) => {
  q('UPDATE galleries SET deleted_at = ?, link_before_delete = link_enabled, link_enabled = 0 WHERE id = ?').run(access.NOW(), req.gallery.id);
  audit(req, req.gallery.id, 'gallery_trash');
  res.json({ ok: true });
});
const loadTrash = (req, res, next) => {
  req.gallery = q('SELECT * FROM galleries WHERE id = ? AND deleted_at IS NOT NULL AND account_id = ?').get(req.params.gid, req.account.id);
  if (!req.gallery) return res.status(404).json({ error: '回收站里没有这个相册' });
  next();
};
app.post('/api/admin/trash/:gid/restore', requireAdmin, loadTrash, (req, res) => {
  q('UPDATE galleries SET deleted_at = NULL, link_enabled = COALESCE(link_before_delete, 1), link_before_delete = NULL WHERE id = ?').run(req.gallery.id);
  audit(req, req.gallery.id, 'gallery_restore');
  res.json({ ok: true });
});
function purge(gid) {
  q('DELETE FROM galleries WHERE id = ? AND deleted_at IS NOT NULL').run(gid);
  fs.rmSync(galleryDir(gid), { recursive: true, force: true }); // 临时 ZIP 由每小时的清理删除
}
app.delete('/api/admin/trash/:gid', requireAdmin, loadTrash, (req, res) => {
  if (req.body?.title !== req.gallery.title) return res.status(400).json({ error: '标题不对，没有删除' });
  purge(req.gallery.id);
  res.json({ ok: true });
});
function emptyTrash() {
  for (const g of q("SELECT id, title FROM galleries WHERE deleted_at < datetime('now', ?)").all(`-${TRASH_DAYS} days`)) {
    console.log(`回收站满 ${TRASH_DAYS} 天，永久删除相册：${g.title}`);
    try { purge(g.id); } catch (e) { console.error('删除失败', e.message); }
  }
}

// 空间：每人有上限；整台服务器也要留一点，不然全站都会停
const RESERVE = Number(process.env.DISK_RESERVE_GB ?? 10) * accounts.GB;
function spaceProblem(a, bytes) {
  if (a.id === OWNER) return null;
  if (people.room(a) < bytes) return '空间已经用完，请先删除不需要的相册（回收站里的也算），或联系我们加大空间';
  const disk = fs.statfsSync(DATA_DIR);
  return disk.bavail * disk.bsize - bytes < RESERVE ? '服务器空间暂时不足，请稍后再试' : null;
}
const checkSpace = (req, res, next) => {
  const error = spaceProblem(req.account, Math.max(0, (Number(req.get('content-length')) || 0) - 1000));
  if (error) return res.status(413).set('Connection', 'close').json({ error });
  next();
};
const IMAGES = ['jpeg', 'png', 'tiff', 'webp', 'heif', 'gif'];
const upload = multer({ dest: path.join(DATA_DIR, 'tmp'), limits: { fileSize: 200 * 1024 * 1024 } });
// ?replace=<照片编号> 当作这张的新版本（文件名可以不同）；?source=<原片编号> 指定这张精修对应哪张原片
app.post('/api/admin/galleries/:gid/photos', requireAdmin, loadGallery, checkSpace, upload.single('file'), async (req, res) => {
  const gid = req.gallery.id, set = req.query.set === 'retouched' ? 'retouched' : 'original';
  if (!req.file) return res.status(400).json({ error: '没有文件' });
  const tmp = req.file.path, made = [];
  const bad = (status, error) => { fs.rmSync(tmp, { force: true }); for (const f of made) fs.rmSync(f, { force: true }); res.status(status).json({ error }); };
  try {
    const filename = path.basename(Buffer.from(req.file.originalname, 'latin1').toString('utf8'));
    const folderId = set === 'original' && req.query.folder
      ? q('SELECT id FROM folders WHERE id = ? AND gallery_id = ?').get(req.query.folder, gid)?.id ?? null
      : null;
    const source = set === 'retouched' && req.query.source ? photoIn(gid, req.query.source) : null;
    if (req.query.source && !isPhoto(source)) return bad(400, '找不到对应的原片');
    const byName = () => q('SELECT * FROM photos WHERE gallery_id = ? AND set_name = ? AND filename = ?').get(gid, set, filename);
    const target = () => (req.query.replace ? photoIn(gid, req.query.replace) : byName());
    const before = target();
    if (req.query.replace) {
      if (before?.set_name !== set || before.kind === 'video') return bad(404, '找不到要更新的照片');
      if (byName() && byName().id !== before.id) return bad(409, `已经有另一张照片叫 ${filename}`);
    }
    // 和现在用的文件一模一样：不算新版本，也不会误标成「已更新」
    const sha256 = await versions.hashFile(tmp);
    if (before && await vers.currentHash(before, fileFor(before, 'full')) === sha256) {
      fs.rmSync(tmp, { force: true });
      if (source) linkSource(req, before, source.id);
      return res.json({ id: before.id, filename, unchanged: true });
    }
    const stored = crypto.randomBytes(12).toString('hex');
    const dir = galleryDir(gid);
    for (const s of ['full', 'web', 'thumb']) { fs.mkdirSync(path.join(dir, s), { recursive: true }); made.push(fileFor({ gallery_id: gid, stored, filename }, s)); }

    // 预览图转换为 sRGB 以保证网页上颜色准确；原图原封不动保留供下载
    const img = sharp(tmp, { failOn: 'none' }).rotate();
    const meta = await img.metadata();
    if (!IMAGES.includes(meta.format)) return bad(400, '只能上传 JPG、PNG、TIFF、WebP 照片或 GIF 动图');
    const kind = meta.pages > 1 && ['gif', 'webp'].includes(meta.format) ? 'gif' : 'photo';
    if (before && before.kind !== kind) return bad(400, '动图和照片不能互相替换，请另外上传');
    if (kind === 'gif') {
      // 会动的版本另外存一份小的，相册才不会卡；封面和选图用第一格。太大的动图就直接用原档
      const f = fileFor({ gallery_id: gid, stored, filename }, 'anim');
      fs.mkdirSync(path.dirname(f), { recursive: true }); made.push(f);
      if (meta.width * (meta.pageHeight || meta.height) * meta.pages > 200e6) fs.copyFileSync(tmp, f);
      else {
        await sharp(tmp, { animated: true, failOn: 'none' }).resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78, effort: 3 }).toFile(f);
        if (fs.statSync(f).size > req.file.size) fs.copyFileSync(tmp, f);
      }
    }
    const takenAt = exifTakenAt(meta.exif);
    const web = await img.clone().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 86, mozjpeg: true }).toFile(path.join(dir, 'web', stored + '.jpg'));
    await img.clone().resize(800, 800, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80, mozjpeg: true }).toFile(path.join(dir, 'thumb', stored + '.jpg'));
    fs.renameSync(tmp, path.join(dir, 'full', stored + path.extname(filename).toLowerCase()));

    const f = { filename, stored, width: web.width, height: web.height, bytes: req.file.size, sha256 };
    // 同时上传很多张时，前面的可能刚好用完空间
    const full = spaceProblem(req.account, f.bytes);
    if (full) { made.push(path.join(dir, 'full', stored + path.extname(filename).toLowerCase())); return bad(413, full); }
    const existing = target();
    const { id, version } = tx(() => {
      let p = existing;
      if (!p) {
        const { lastInsertRowid } = q('INSERT INTO photos (gallery_id, set_name, filename, stored, width, height, size, folder_id, taken_at, kind, source_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(gid, set, filename, stored, f.width, f.height, f.bytes, folderId, takenAt, kind, kind === 'gif' ? 'none' : null); // 动图没有对应的原片
        p = { id: Number(lastInsertRowid), gallery_id: gid, set_name: set };
      } else if (!req.query.replace) q('UPDATE photos SET folder_id = ?, taken_at = ? WHERE id = ?').run(folderId, takenAt, p.id);
      const v = vers.add(p, f);
      if (existing) tweakUpdated(p, v);
      if (source) q("UPDATE photos SET source_photo_id = ?, source_state = 'manual' WHERE id = ?").run(source.id, p.id);
      vers.link(gid);
      audit(req, gid, existing ? 'photo_replace' : 'photo_upload', { photo: p.id, before: existing ? { filename: existing.filename, version: existing.version } : null, after: existing ? { filename, version: v } : set });
      return { id: p.id, version: v };
    });
    checkDelivered(gid);
    res.json({ id, version, filename, width: web.width, height: web.height, format: meta.format });
  } catch (e) {
    console.error(e);
    bad(400, '无法处理该图片：' + e.message);
  }
});

// ---------- 影片 ----------
const videos = video.create({ q, galleryDir, onReady(j, f) {
  const gid = j.gallery_id, sys = { get: () => '' };
  const old = (j.replace_id && photoIn(gid, j.replace_id)) || q("SELECT * FROM photos WHERE gallery_id = ? AND kind = 'video' AND filename = ?").get(gid, f.filename);
  tx(() => {
    const id = old?.id ?? Number(q("INSERT INTO photos (gallery_id, set_name, kind, filename, stored, taken_at) VALUES (?, 'original', 'video', ?, ?, ?)").run(gid, f.filename, f.stored, f.taken_at).lastInsertRowid);
    const v = vers.add({ id, gallery_id: gid, set_name: 'original' }, f);
    audit(sys, gid, old ? 'photo_replace' : 'photo_upload', { photo: id, before: old ? { filename: old.filename, version: old.version } : null, after: old ? { filename: f.filename, version: v } : 'video' });
  });
} });
app.get('/api/admin/galleries/:gid/videos', requireAdmin, loadGallery, (req, res) => res.json(videos.list(req.gallery.id)));
app.post('/api/admin/galleries/:gid/videos', requireAdmin, loadGallery, (req, res) => {
  const gid = req.gallery.id, bytes = Number(req.body.bytes), filename = path.basename(String(req.body.filename || '')).slice(-200);
  if (!videos.ready) return res.status(503).json({ error: '服务器还没有安装影片处理工具（ffmpeg），暂时不能上传影片' });
  if (!video.EXT.includes(path.extname(filename).toLowerCase())) return res.status(400).json({ error: '影片只能上传 MP4 或 MOV' });
  if (!Number.isSafeInteger(bytes) || bytes < 1) return res.status(400).json({ error: '这个文件是空的' });
  if (bytes > video.MAX_BYTES) return res.status(413).json({ error: `影片太大了，最多 ${Math.round(video.MAX_BYTES / accounts.GB)} GB` });
  const target = req.body.replace ? photoIn(gid, req.body.replace) : null;
  if (req.body.replace && target?.kind !== 'video') return res.status(404).json({ error: '找不到要更新的影片' });
  if (target && q("SELECT 1 FROM photos WHERE gallery_id = ? AND kind = 'video' AND filename = ? AND id <> ?").get(gid, filename, target.id)) return res.status(409).json({ error: `已经有另一部影片叫 ${filename}` });
  const resumed = videos.list(gid).some((j) => j.status === 'uploading' && j.filename === filename && j.bytes === bytes);
  // 原档之外还要放一份播放用的，整台服务器也要留空间
  const disk = fs.statfsSync(DATA_DIR);
  const full = resumed ? null : spaceProblem(req.account, bytes) || (disk.bavail * disk.bsize < bytes * 2 + 2e9 ? '服务器空间暂时不足，请稍后再试' : null);
  if (full) return res.status(413).json({ error: full });
  res.json({ ...videos.view(videos.begin(gid, { filename, bytes, replace_id: target?.id ?? null })), chunk: video.CHUNK });
});
function loadVideoJob(req, res, next) {
  req.job = videos.get(req.params.vid);
  if (!req.job || !myGallery(req, req.job.gallery_id)) return res.status(404).json({ error: '找不到这个上传，请重新选择影片' });
  next();
}
app.put('/api/admin/videos/:vid', requireAdmin, loadVideoJob, async (req, res) => {
  try { res.json(videos.view(await videos.write(req.job, Number(req.query.at), req))); }
  catch (e) {
    if (res.headersSent || res.destroyed) return;
    if (!e.known) console.error('影片上传中断', e.message);
    const now = videos.get(req.job.id);
    res.status(e.status || 400).set('Connection', 'close').json({ error: e.known ? e.message : '上传中断，请再试一次', received: now?.received ?? 0, status: now?.status });
  }
});
app.delete('/api/admin/videos/:vid', requireAdmin, loadVideoJob, (req, res) => { videos.remove(req.job); res.json({ ok: true }); });

// 上传了新版本：待处理的微调自动变成「已更新，待客户确认」
function tweakUpdated(p, v) {
  if (!q("UPDATE revisions SET status = 'updated', done_at = datetime('now'), resolved_version = ? WHERE photo_id = ? AND done_at IS NULL").run(v, p.id).changes) return;
  q("UPDATE messages SET read_at = datetime('now') WHERE photo_id = ? AND read_at IS NULL").run(p.id);
  flow.message(p.gallery_id, p.id, 'tweak', 'system', '', `已更新到第 ${v} 版`, v);
  finishTweaks(p.gallery_id);
}
function linkSource(req, p, sourceId) {
  q('UPDATE photos SET source_photo_id = ?, source_state = ? WHERE id = ?').run(sourceId, sourceId ? 'manual' : 'none', p.id);
  audit(req, p.gallery_id, 'photo_link', { photo: p.id, after: sourceId ? q('SELECT filename FROM photos WHERE id = ?').get(sourceId).filename : '没有对应原片' });
}
function loadPhoto(req, res, next) {
  req.photo = q('SELECT * FROM photos WHERE id = ?').get(Number(req.params.pid) || 0);
  if (!req.photo || !myGallery(req, req.photo.gallery_id)) return res.status(404).json({ error: '照片不存在' });
  next();
}
app.put('/api/admin/photos/:pid/source', requireAdmin, loadPhoto, (req, res) => {
  const p = req.photo, src = req.body.source_id ? photoIn(p.gallery_id, req.body.source_id) : null;
  if (p.set_name !== 'retouched' || (req.body.source_id && !isPhoto(src))) return res.status(400).json({ error: '找不到对应的原片' });
  linkSource(req, p, src?.id ?? null);
  checkDelivered(p.gallery_id);
  res.json({ ok: true });
});
app.get('/api/admin/photos/:pid/versions', requireAdmin, loadPhoto, (req, res) => {
  res.json(q(`SELECT id, version, original_filename AS filename, width, height, bytes, stored, ${localTime('created_at')} AS time FROM deliverables WHERE photo_id = ? ORDER BY version DESC`).all(req.photo.id)
    .map(({ stored, ...v }) => ({ ...v, current: v.version === req.photo.version })));
});
// 用回旧版本：当作新的一版加在最后，历史不会被改写
app.post('/api/admin/photos/:pid/versions/:vid/use', requireAdmin, loadPhoto, (req, res) => {
  const p = req.photo, d = q('SELECT * FROM deliverables WHERE id = ? AND photo_id = ?').get(req.params.vid, p.id);
  if (!d) return res.status(404).json({ error: '找不到这个版本' });
  if (d.version === p.version) return res.json({ ok: true });
  if (!fs.existsSync(fileFor({ ...p, stored: d.stored, filename: d.original_filename }, 'full'))) return res.status(410).json({ error: '这个版本的文件已经不在了' });
  if (q('SELECT 1 FROM photos WHERE gallery_id = ? AND set_name = ? AND filename = ? AND id <> ?').get(p.gallery_id, p.set_name, d.original_filename, p.id)) return res.status(409).json({ error: `已经有另一张照片叫 ${d.original_filename}` });
  const v = tx(() => vers.add(p, { ...d, filename: d.original_filename }));
  audit(req, p.gallery_id, 'version_restore', { photo: p.id, before: `第 ${p.version} 版`, after: `第 ${d.version} 版` });
  res.json({ ok: true, version: v });
});
// 换了文件名重新导出的成片，会变成另一张；合并后成为目标照片的新版本
app.post('/api/admin/photos/:pid/merge', requireAdmin, loadPhoto, (req, res) => {
  const p = req.photo, t = photoIn(p.gallery_id, req.body.into);
  if (!t || t.id === p.id || t.set_name !== 'retouched' || p.set_name !== 'retouched' || t.kind !== p.kind) return res.status(400).json({ error: '找不到要合并的成片' });
  if (q('SELECT 1 FROM revisions WHERE photo_id = ?').get(p.id) || q('SELECT 1 FROM messages WHERE photo_id = ?').get(p.id)) return res.status(409).json({ error: '这张已经有客户的微调记录，不能合并' });
  const d = vers.of(p.id);
  tx(() => {
    for (const f of d.reverse()) { // 从旧到新接在目标的历史后面
      const v = vers.add(t, { ...f, filename: f.original_filename });
      if (f === d.at(-1)) tweakUpdated(t, v);
    }
    q('UPDATE galleries SET cover_photo_id = ? WHERE cover_photo_id = ?').run(t.id, p.id);
    q('DELETE FROM photos WHERE id = ?').run(p.id); // 文件已经归到目标照片，不删
    audit(req, p.gallery_id, 'photo_merge', { photo: t.id, before: t.filename, after: p.filename });
  });
  res.json({ ok: true, id: t.id });
});
function removePhotos(req, list) {
  const files = list.flatMap((p) => [p, ...vers.of(p.id).map((x) => ({ ...x, filename: x.original_filename }))]);
  // 资料先全部删成功，才动文件：中途出错时不会剩下没有文件的照片
  tx(() => {
    for (const p of list) {
      audit(req, p.gallery_id, 'photo_delete', { before: p.filename });
      q('DELETE FROM photos WHERE id = ?').run(p.id);
      q('UPDATE galleries SET cover_photo_id = NULL WHERE cover_photo_id = ?').run(p.id);
    }
  });
  for (const d of files) for (const s of SIZES) fs.rmSync(fileFor(d, s), { force: true });
}
app.delete('/api/admin/photos/:pid', requireAdmin, loadPhoto, (req, res) => { removePhotos(req, [req.photo]); res.json({ ok: true }); });
app.post('/api/admin/galleries/:gid/photos/delete', requireAdmin, loadGallery, (req, res) => {
  const ids = new Set(Array.isArray(req.body.photo_ids) ? req.body.photo_ids.map(Number) : []);
  const list = q('SELECT * FROM photos WHERE gallery_id = ?').all(req.gallery.id).filter((p) => ids.has(p.id));
  if (!list.length) return res.status(400).json({ error: '这些照片已经不在了' });
  removePhotos(req, list);
  res.json({ ok: true, deleted: list.length });
});

// ---------- 客户 ----------
const suggestionsOf = (gid, actorId = null) => q(`SELECT s.photo_id, s.note, a.name FROM suggestions s JOIN gallery_actors a ON a.id = s.actor_id
  WHERE s.gallery_id = ? ${actorId ? 'AND s.actor_id = ?' : ''} ORDER BY s.created_at`).all(...(actorId ? [gid, actorId] : [gid]));

// 给客户页面的资料：只列出需要的栏位，内部编号和密码都不外传
function publicGallery(req, g) {
  const out = {};
  for (const f of ['title', 'subtitle', 'event_date', 'select_limit', 'submitted_at', 'offer_retouch', 'revision_submitted_at', 'expires_at', 'delivered_at', 'selection_locked_at', 'change_requested_at', 'welcome', 'story', ...Object.keys(DESIGN)]) out[f] = g[f];
  const brand = brandOf(g.account_id);
  return { ...out, look: brand.look(g), brand: brand.view(g), role: req.actor.role, actor_name: req.actor.name, has_password: !!g.password_hash,
    // 后台「相册设计」的实时预览：四种主题先给齐，点了马上换
    ...(isAdmin(req) ? { looks: Object.fromEntries(DESIGN.theme.values.map((theme) => [theme, brand.look({ ...g, theme })])) } : {}),
    can: { select: !!g.offer_retouch && (!!g.allow_select || isAdmin(req)), original: canDownload(req, g, 'original'), retouched: canDownload(req, g, 'retouched'), video: canDownload(req, g, 'video') } };
}

app.post('/api/g/:gid/auth', loadClient, async (req, res) => {
  const g = req.gallery;
  if (!g.password_hash) return res.json({ ok: true });
  // 客户打错几次都能马上再试；一分钟内错满 30 次的是机器，才挡一下
  const t = limits.begin(req, 'g:' + g.id, { perMinute: 30 });
  // 有人乱猜时，15 分钟内最多记 5 笔，不会把操作记录塞满
  const note = (action) => { if (q("SELECT COUNT(*) AS n FROM audit WHERE gallery_id = ? AND action = ? AND created_at > datetime('now', '-15 minutes')").get(g.id, action).n < 5) audit(req, g.id, action); };
  if (t.blocked) { note('auth_blocked'); return res.status(429).json({ error: '试得太快了，请等一下再试' }); }
  if (typeof req.body.password !== 'string' || !await access.verifyPassword(req.body.password.trim(), g.password_hash)) {
    note('auth_fail');
    await t.fail();
    return res.status(401).json({ error: '密码不正确，请再试一次' });
  }
  t.ok();
  // 旧版本设的密码只有哈希：客户输对了，就补上加密的那一份
  if (!openPw(g)) q('UPDATE galleries SET password_enc = ? WHERE id = ? AND password_hash = ?').run(sealPw(g.id, g.password_hash, req.body.password.trim()), g.id, g.password_hash);
  res.cookie('g_' + g.id, passFor(g), cookieOpts).json({ ok: true });
});

app.get('/api/g/:gid', loadClient, (req, res) => {
  const g = req.gallery;
  const first = q('SELECT id FROM photos WHERE gallery_id = ? ORDER BY id LIMIT 1').get(g.id);
  const cover_id = g.cover_photo_id || first?.id || null;
  if (!hasAccess(req, g)) return res.status(403).json({ error: 'password', gallery: { title: g.title, event_date: g.event_date, cover_id, cover_focus: g.cover_focus, lang: g.lang, look: brandOf(g.account_id).look(g), brand: brandOf(g.account_id).view(g) } });
  // 隐藏文件夹里的照片客户看不到
  const folders = foldersOf(g.id).filter((f) => !f.hidden).map(({ id, name }) => ({ id, name }));
  const photos = sortPhotos(q(`
    SELECT p.id, p.set_name, p.filename, p.width, p.height, p.folder_id, p.taken_at, p.sort_pos, p.stored, p.version, p.kind, p.duration, p.size FROM photos p
    LEFT JOIN folders f ON f.id = p.folder_id
    WHERE p.gallery_id = ? AND COALESCE(f.hidden, 0) = 0
      AND (p.set_name = 'original' OR ? = 1)`).all(g.id, g.offer_retouch ? 1 : 0), folders, g.sort_mode)
    .map(({ taken_at, sort_pos, stored, duration, size, ...p }) => ({ ...p, set_name: groupOf(p), v: ver({ stored }), ...(p.kind === 'video' ? { duration, size } : {}) }));
  const favorites = req.actor.role === 'guest' ? [] : q('SELECT photo_id, note FROM favorites WHERE gallery_id = ?').all(g.id);
  const guest = req.actor.role === 'guest';
  // 亲友只看到自己推荐的；主客户看到所有亲友的推荐
  const suggestions = g.offer_retouch ? suggestionsOf(g.id, guest ? req.actor.id : null) : [];
  const revisions = g.offer_retouch && !guest ? q('SELECT photo_id, note, done_at, status FROM revisions WHERE gallery_id = ?').all(g.id) : [];
  // 备选、排除、和摄影师的对话只有主客户看得到
  const marks = guest ? [] : q('SELECT photo_id, mark, note FROM marks WHERE gallery_id = ?').all(g.id);
  const messages = guest || !g.offer_retouch ? [] : flow.messages(g.id, localTime).map(({ read_at, ...m }) => m);
  const round = q("SELECT COUNT(*) AS n FROM rounds WHERE gallery_id = ? AND kind = 'selection'").get(g.id).n;
  track(req, res, g.id, 'visit');
  res.json({ gallery: { ...publicGallery(req, g), cover_id }, photos, favorites, folders, revisions, suggestions, marks, messages, round });
});

// 客户放大看某张照片时由页面上报
app.post('/api/g/:gid/view/:pid', loadClient, requireAccess, (req, res) => {
  const p = q('SELECT id FROM photos WHERE id = ? AND gallery_id = ?').get(req.params.pid, req.gallery.id);
  if (p) track(req, res, req.gallery.id, 'view', p.id);
  res.sendStatus(204);
});

const limitHit = (g) => (g.select_limit > 0 && q('SELECT COUNT(*) AS n FROM favorites WHERE gallery_id = ?').get(g.id).n >= g.select_limit
  ? `最多只能选 ${g.select_limit} 张哦，可以先取消几张再选` : null);
// 备选 / 确定 / 排除：yes 就是正式选片，提交时只算 yes；换来换去备注都会留着
app.put('/api/g/:gid/marks/:pid', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery, mark = req.body.mark ?? null;
  if (!g.offer_retouch || (!g.allow_select && !isAdmin(req))) return res.status(403).json({ error: '这个相册目前不开放选片' });
  if (g.submitted_at && !isAdmin(req)) return res.status(409).json({ error: '选片已提交，如需修改请申请修改' });
  const p = photoIn(g.id, req.params.pid);
  if (!isPhoto(p) || (isHiddenPhoto(p) && !isAdmin(req))) return res.status(404).json({ error: '照片不存在' });
  if (![null, 'yes', 'maybe', 'no'].includes(mark)) return res.status(400).json({ error: '无效的标记' });
  const fav = q('SELECT note FROM favorites WHERE photo_id = ? AND gallery_id = ?').get(p.id, g.id), old = q('SELECT mark, note FROM marks WHERE photo_id = ?').get(p.id);
  const was = fav ? 'yes' : old?.mark ?? null, note = fav?.note ?? old?.note ?? '';
  if (was === mark) return res.json({ ok: true, note });
  if (mark === 'yes' && limitHit(g)) return res.status(409).json({ error: limitHit(g) });
  tx(() => {
    q('DELETE FROM favorites WHERE photo_id = ? AND gallery_id = ?').run(p.id, g.id); q('DELETE FROM marks WHERE photo_id = ?').run(p.id);
    if (mark === 'yes') q('INSERT INTO favorites (gallery_id, photo_id, note, actor_id) VALUES (?, ?, ?, ?)').run(g.id, p.id, note, req.actor.id);
    else if (mark) q('INSERT INTO marks (gallery_id, photo_id, mark, note) VALUES (?, ?, ?, ?)').run(g.id, p.id, mark, note);
    audit(req, g.id, mark === 'yes' ? 'select' : mark ? 'mark_' + mark : was === 'yes' ? 'unselect' : 'mark_clear', { photo: p.id, before: was, after: mark === 'yes' ? note || null : null });
  });
  res.json({ ok: true, note });
});
app.put('/api/g/:gid/favorites/:pid', loadClient, requireAccess, (req, res) => {
  const g = req.gallery, guest = req.actor.role === 'guest';
  if (!g.offer_retouch || (!g.allow_select && !isAdmin(req))) return res.status(403).json({ error: '这个相册目前不开放选片' });
  if (g.submitted_at && !isAdmin(req)) return res.status(409).json({ error: '选片已提交，如需修改请联系摄影师' });
  const p = q("SELECT id, folder_id FROM photos WHERE id = ? AND gallery_id = ? AND set_name = 'original' AND kind = 'photo'").get(req.params.pid, g.id);
  if (!p || (isHiddenPhoto(p) && !isAdmin(req))) return res.status(404).json({ error: '照片不存在' });
  const note = String(req.body.note || '').slice(0, 1000);
  if (guest) {
    const old = q('SELECT note FROM suggestions WHERE photo_id = ? AND actor_id = ?').get(p.id, req.actor.id);
    q(`INSERT INTO suggestions (gallery_id, photo_id, actor_id, note) VALUES (?, ?, ?, ?)
       ON CONFLICT (photo_id, actor_id) DO UPDATE SET note = excluded.note`).run(g.id, p.id, req.actor.id, note);
    if (!old || old.note !== note) audit(req, g.id, old ? 'suggest_note' : 'suggest', { photo: p.id, before: old?.note, after: note || null });
    return res.json({ ok: true });
  }
  const old = q('SELECT note FROM favorites WHERE gallery_id = ? AND photo_id = ?').get(g.id, p.id);
  if (!old && limitHit(g)) return res.status(409).json({ error: limitHit(g) });
  q('DELETE FROM marks WHERE photo_id = ?').run(p.id);
  q(`INSERT INTO favorites (gallery_id, photo_id, note, actor_id) VALUES (?, ?, ?, ?)
     ON CONFLICT (gallery_id, photo_id) DO UPDATE SET note = excluded.note, actor_id = excluded.actor_id`).run(g.id, p.id, note, req.actor.id);
  if (!old) audit(req, g.id, 'select', { photo: p.id, after: note || null });
  else if (old.note !== note) { audit(req, g.id, 'note', { photo: p.id, before: old.note, after: note }); noteNotice(req, '选片备注'); }
  res.json({ ok: true });
});

app.delete('/api/g/:gid/favorites/:pid', loadClient, requireAccess, (req, res) => {
  const g = req.gallery;
  if (g.submitted_at && !isAdmin(req)) return res.status(409).json({ error: '选片已提交，如需修改请联系摄影师' });
  if (!g.allow_select && !isAdmin(req)) return res.status(403).json({ error: '这个相册目前不开放选片' });
  if (req.actor.role === 'guest') {
    if (q('DELETE FROM suggestions WHERE gallery_id = ? AND photo_id = ? AND actor_id = ?').run(g.id, req.params.pid, req.actor.id).changes) audit(req, g.id, 'unsuggest', { photo: Number(req.params.pid) });
    return res.json({ ok: true });
  }
  const old = q('SELECT note FROM favorites WHERE gallery_id = ? AND photo_id = ?').get(g.id, req.params.pid);
  q('DELETE FROM favorites WHERE gallery_id = ? AND photo_id = ?').run(g.id, req.params.pid);
  if (old) audit(req, g.id, 'unselect', { photo: Number(req.params.pid), before: old.note || null });
  res.json({ ok: true });
});

// 客户对精修照片标记「需要微调」（可写备注）；提交后锁定，摄影师解锁或开新一轮才能再改
function revisionGuard(req, res) {
  const g = req.gallery;
  if (!g.offer_retouch) return res.status(403).json({ error: '这个相册不提供精修' });
  if (g.revision_submitted_at && !isAdmin(req)) return res.status(409).json({ error: '微调需求已提交，如需修改请联系摄影师' });
  const p = q("SELECT id, version FROM photos WHERE id = ? AND gallery_id = ? AND set_name = 'retouched'").get(req.params.pid, g.id);
  if (!p) return res.status(404).json({ error: '照片不存在' });
  return p;
}
app.put('/api/g/:gid/revisions/:pid', loadClient, requireAccess, requireOwner, (req, res) => {
  const p = revisionGuard(req, res); if (!p?.id) return;
  // 已经处理过的照片再提一次 = 针对新版本的新需求
  const old = q('SELECT note, done_at FROM revisions WHERE gallery_id = ? AND photo_id = ?').get(req.gallery.id, p.id);
  const note = String(req.body.note || '').slice(0, 1000);
  if (!old || (old.done_at && req.body.again)) {
    q(`INSERT INTO revisions (gallery_id, photo_id, note, actor_id, status, version) VALUES (?, ?, ?, ?, 'open', ?)
       ON CONFLICT (gallery_id, photo_id) DO UPDATE SET note = excluded.note, actor_id = excluded.actor_id, prev_status = revisions.status,
         status = 'open', done_at = NULL, version = excluded.version, resolved_version = NULL`).run(req.gallery.id, p.id, note, req.actor.id, p.version);
    audit(req, req.gallery.id, 'revision_mark', { photo: p.id, after: note || null });
  } else if (old.done_at) return res.status(409).json({ error: '这张已经处理过了，请点「还想再调」' });
  else if (old.note !== note) {
    q('UPDATE revisions SET note = ?, actor_id = ? WHERE gallery_id = ? AND photo_id = ?').run(note, req.actor.id, req.gallery.id, p.id);
    audit(req, req.gallery.id, 'revision_note', { photo: p.id, before: old.note, after: note }); noteNotice(req, '微调说明');
  }
  res.json({ ok: true });
});
app.delete('/api/g/:gid/revisions/:pid', loadClient, requireAccess, requireOwner, (req, res) => {
  const p = revisionGuard(req, res); if (!p?.id) return;
  const r = q('SELECT done_at, prev_status FROM revisions WHERE gallery_id = ? AND photo_id = ?').get(req.gallery.id, p.id);
  if (!r || r.done_at) return res.json({ ok: true });
  // 之前处理过、又反悔再标记的：取消后回到原来的状态，不丢记录
  if (r.prev_status) q("UPDATE revisions SET status = prev_status, prev_status = NULL, note = '', done_at = datetime('now') WHERE gallery_id = ? AND photo_id = ?").run(req.gallery.id, p.id);
  else q('DELETE FROM revisions WHERE gallery_id = ? AND photo_id = ?').run(req.gallery.id, p.id);
  audit(req, req.gallery.id, 'revision_unmark', { photo: p.id });
  res.json({ ok: true, status: r.prev_status });
});
app.post('/api/g/:gid/revisions/submit', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery;
  if (!g.offer_retouch) return res.status(403).json({ error: '这个相册不提供精修' });
  if (g.revision_submitted_at) return res.json({ ok: true, already: true });
  const { n } = q('SELECT COUNT(*) AS n FROM revisions WHERE gallery_id = ? AND done_at IS NULL').get(g.id);
  if (n === 0) return res.status(400).json({ error: '还没有标记需要微调的照片' });
  if (req.body?.count != null && req.body.count !== n) return res.status(409).json({ error: '标记的照片刚刚有变动，请刷新后再确认一次' });
  const at = access.NOW();
  tx(() => {
    q('UPDATE galleries SET revision_submitted_at = ? WHERE id = ?').run(at, g.id);
    flow.submit(g.id, 'tweak', at, req.actor);
    audit(req, g.id, 'revision_submit', { after: q('SELECT photo_id, note FROM revisions WHERE gallery_id = ? AND done_at IS NULL').all(g.id) });
  });
  notices.add(g.id, 'revision_submit', `revision:${g.id}:${crypto.randomUUID()}`, `${g.title}：客户提交了微调`, `${n} 张精修需要调整。`);
  res.json({ ok: true, submitted_at: at });
});
// 客户看过更新后的成片：满意 / 还想再调
app.post('/api/g/:gid/revisions/:pid/:op', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery, { op } = req.params;
  const r = q('SELECT r.*, p.version AS now FROM revisions r JOIN photos p ON p.id = r.photo_id WHERE r.gallery_id = ? AND r.photo_id = ?').get(g.id, Number(req.params.pid) || 0);
  if (!g.offer_retouch || !r) return res.status(404).json({ error: '照片不存在' });
  if (op === 'confirm') {
    if (r.status === 'confirmed') return res.json({ ok: true });
    if (!r.done_at) return res.status(409).json({ error: '摄影师还在处理这张' });
    q("UPDATE revisions SET status = 'confirmed' WHERE gallery_id = ? AND photo_id = ?").run(g.id, r.photo_id);
    q("UPDATE round_items SET status = 'confirmed' WHERE photo_id = ? AND round_id = (SELECT MAX(i.round_id) FROM round_items i JOIN rounds x ON x.id = i.round_id WHERE i.photo_id = ? AND x.kind = 'tweak')").run(r.photo_id, r.photo_id);
    flow.message(g.id, r.photo_id, 'tweak', 'system', '', '客户已确认', r.now);
    audit(req, g.id, 'revision_confirm', { photo: r.photo_id });
    const { n, left } = q("SELECT COUNT(*) AS n, SUM(status <> 'confirmed') AS left FROM revisions WHERE gallery_id = ?").get(g.id);
    if (!left) notices.add(g.id, 'tweak_done', `tweakdone:${g.id}:${crypto.randomUUID()}`, `${g.title}：客户确认微调完成`, `${n} 张微调都确认好了。`);
    return res.json({ ok: true });
  }
  // 这一批还在处理中：直接追加进去，摄影师马上看得到
  if (op === 'again' && g.revision_submitted_at) {
    const body = textOf(req.body?.body);
    if (!r.done_at) return res.status(409).json({ error: '摄影师还在处理这张' });
    if (!body) return res.status(400).json({ error: '请写下还想调整的地方' });
    tx(() => {
      q("UPDATE revisions SET status = 'open', done_at = NULL, resolved_version = NULL, version = ?, note = ?, prev_status = NULL WHERE gallery_id = ? AND photo_id = ?").run(r.now, body, g.id, r.photo_id);
      flow.message(g.id, r.photo_id, 'tweak', 'owner', req.actor.name, body, r.now);
      audit(req, g.id, 'revision_mark', { photo: r.photo_id, after: body });
    });
    replyNotice(req, '还想再调整');
    return res.json({ ok: true });
  }
  res.status(400).json({ error: '无效的操作' });
});
// 客户在对话里回复；10 分钟内合并成一条通知
function replyNotice(req, what) {
  const g = req.gallery, slot = Math.floor(Date.now() / 600e3);
  const n = q("SELECT COUNT(DISTINCT photo_id) AS n FROM messages WHERE gallery_id = ? AND role = 'owner' AND created_at >= datetime(?, 'unixepoch')").get(g.id, slot * 600).n;
  notices.add(g.id, 'note', `reply:${g.id}:${what}:${slot}`, `${g.title}：客户${what}`, `${n} 张照片有新的留言。`, 10);
}
app.post('/api/g/:gid/messages', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery, p = photoIn(g.id, req.body?.photo_id), body = textOf(req.body?.body);
  if (!body) return res.status(400).json({ error: '请写下内容' });
  // 只能接着已有的对话回复
  if (!g.offer_retouch || !p || (isHiddenPhoto(p) && !isAdmin(req)) || !q('SELECT 1 FROM messages WHERE photo_id = ?').get(p.id)) return res.status(404).json({ error: '找不到这段对话' });
  if (isAdmin(req)) return res.status(403).json({ error: '预览时不能代替客户留言，请在后台回复' });
  flow.message(g.id, p.id, p.set_name === 'retouched' ? 'tweak' : 'selection', 'owner', req.actor.name, body, p.version);
  audit(req, g.id, 'message', { photo: p.id, after: body });
  replyNotice(req, '回复了备注');
  res.json({ ok: true });
});

app.post('/api/g/:gid/submit', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery;
  if (!g.offer_retouch) return res.status(403).json({ error: '这个相册不提供精修选片' });
  if (!g.allow_select && !isAdmin(req)) return res.status(403).json({ error: '这个相册目前不开放选片' });
  if (g.submitted_at) return res.json({ ok: true, already: true });
  const { n } = q('SELECT COUNT(*) AS n FROM favorites WHERE gallery_id = ?').get(g.id);
  if (n === 0) return res.status(400).json({ error: '还没有选择任何照片' });
  // 弹窗上看到的张数和现在的不同（例如另一台手机刚改过）就不提交
  if (req.body?.count != null && req.body.count !== n) return res.status(409).json({ error: '选片刚刚有变动，请刷新后再确认一次' });
  const at = access.NOW();
  tx(() => {
    q('UPDATE galleries SET submitted_at = ?, delivered_at = CASE WHEN ? THEN delivered_at END WHERE id = ?').run(at, flow.covered(g.id) >= n ? 1 : 0, g.id);
    flow.submit(g.id, 'selection', at, req.actor);
    audit(req, g.id, 'submit', { after: q('SELECT f.photo_id, p.filename, p.stored, f.note FROM favorites f JOIN photos p ON p.id = f.photo_id WHERE f.gallery_id = ?').all(g.id) });
  });
  const noted = q("SELECT COUNT(*) AS n FROM favorites WHERE gallery_id = ? AND note <> ''").get(g.id).n;
  notices.add(g.id, 'submit', `submit:${g.id}:${crypto.randomUUID()}`, `${g.title}：客户提交了选片`, `共 ${n} 张${noted ? `，其中 ${noted} 张有备注` : ''}。`);
  res.json({ ok: true, submitted_at: at });
});
// 提交后想改：先向摄影师申请，解锁后才能动
app.post('/api/g/:gid/change-request', loadClient, requireAccess, requireOwner, (req, res) => {
  const g = req.gallery;
  if (!g.submitted_at || g.selection_locked_at) return res.status(409).json({ error: g.submitted_at ? '摄影师已经开始精修，请直接联系摄影师' : '选片还没提交，可以直接修改' });
  if (g.change_requested_at) return res.json({ ok: true, already: true });
  const note = textOf(req.body?.note);
  q('UPDATE galleries SET change_requested_at = ?, change_request_note = ? WHERE id = ?').run(access.NOW(), note, g.id);
  audit(req, g.id, 'change_request', { after: note || null });
  notices.add(g.id, 'change_request', `change:${g.id}:${g.submitted_at}:${crypto.randomUUID()}`, `${g.title}：客户申请修改选片`, note || '客户没有写原因。');
  res.json({ ok: true });
});

// 后台看图
app.get('/img/:pid/:size', requireAdmin, (req, res) => {
  const p = q('SELECT * FROM photos WHERE id = ?').get(req.params.pid);
  if (!p || !myGallery(req, p.gallery_id) || !SIZES.includes(req.params.size)) return res.sendStatus(404);
  if (req.params.size === 'full') return res.download(fileFor(p, 'full'), p.filename);
  res.set('Cache-Control', 'private, max-age=31536000, immutable').sendFile(fileFor(p, req.params.size), (e) => { if (e && !res.headersSent) res.sendStatus(404); });
});
// 后台看某个旧版本
app.get('/img/v/:vid/:size', requireAdmin, (req, res) => {
  const d = q('SELECT gallery_id, stored, original_filename AS filename FROM deliverables WHERE id = ?').get(req.params.vid);
  if (!d || !myGallery(req, d.gallery_id) || !SIZES.includes(req.params.size)) return res.sendStatus(404);
  const gone = (e) => { if (e && !res.headersSent) res.sendStatus(404); };
  if (req.params.size === 'full') return res.download(fileFor(d, 'full'), d.filename, gone);
  res.set('Cache-Control', 'private, max-age=31536000, immutable').sendFile(fileFor(d, req.params.size), gone);
});
// 客户看图：网址必须带有效的链接 token，不能靠猜照片编号访问
app.get('/i/:gid/:pid/:size', loadClient, (req, res) => {
  const { size } = req.params, g = req.gallery;
  if (!SIZES.includes(size)) return res.sendStatus(404);
  const p = q('SELECT * FROM photos WHERE id = ? AND gallery_id = ?').get(req.params.pid, g.id);
  if (!p) return res.sendStatus(404);
  // 封面图允许在密码页显示
  const isCover = ['thumb', 'web'].includes(size) && (g.cover_photo_id === p.id ||
    (!g.cover_photo_id && q('SELECT id FROM photos WHERE gallery_id = ? ORDER BY id LIMIT 1').get(g.id)?.id === p.id));
  if (!isCover && !hasAccess(req, g)) return res.sendStatus(403);
  if (!isCover && !isAdmin(req) && (isHiddenPhoto(p) || (p.set_name === 'retouched' && !g.offer_retouch))) return res.sendStatus(404);
  if (size === 'full') {
    if (!canDownload(req, g, groupOf(p))) return res.sendStatus(403);
    res.set('Cache-Control', 'private, no-store');
    visitorOf(req, res); // cookie 要在发文件之前设好
    // 完整发出才算一次下载；同一个人一分钟内重复下载同一张只算一次
    return res.download(fileFor(p, 'full'), p.filename, (e) => {
      const range = /-(\d+)\/(\d+)/.exec(res.getHeader('content-range') || '');
      if (!e && req.method === 'GET' && (!range || +range[1] === +range[2] - 1)) track(req, res, g.id, 'download', p.id);
    });
  }
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(fileFor(p, size), (e) => { if (e && !res.headersSent) res.sendStatus(404); });
});

// ---------- 打包下载 ----------
// scope = retouched 精修成片 | original 原片 | favorites 客户选片 | all 全部 | folder:<id> 单个文件夹
// ZIP 里固定分文件夹，精修和原片不会混在一起
const say = (g, text) => (g.lang === 'en' && EN[text]) || text;
function collectFiles(req, g, scope) {
  const admin = isAdmin(req);
  const folders = foldersOf(g.id).filter((f) => admin || !f.hidden);
  const folderName = new Map(folders.map((f) => [f.id, safeName(f.name)]));
  const photos = sortPhotos(q('SELECT * FROM photos WHERE gallery_id = ?').all(g.id)
    .filter((p) => p.kind !== 'video' && (!p.folder_id || folderName.has(p.folder_id))) // 影片太大，不打包，另外逐个下载
    .filter((p) => (g.offer_retouch || p.set_name === 'original') && canDownload(req, g, p.set_name)), folders, g.sort_mode);
  const dirs = g.lang === 'en' ? ['01_Retouched/', '02_Originals/', '03_Selected/'] : ['01_精修成片/', '02_调色原片/', '03_客户选片/'];
  const retouched = photos.filter((p) => p.set_name === 'retouched').map((p) => [p, dirs[0]]);
  const inFolder = (p) => [p, dirs[1] + (p.folder_id ? folderName.get(p.folder_id) + '/' : '')];
  const originals = photos.filter((p) => p.set_name === 'original');
  let label, list;
  if (scope === 'retouched') [label, list] = ['精修成片', retouched];
  else if (scope === 'original') [label, list] = ['调色原片', originals.map(inFolder)];
  else if (scope === 'all') [label, list] = ['精修成片 + 调色原片', [...retouched, ...originals.map(inFolder)]];
  else if (scope === 'favorites') {
    const fav = new Set(q('SELECT photo_id FROM favorites WHERE gallery_id = ?').all(g.id).map((f) => f.photo_id));
    [label, list] = ['客户选片', originals.filter((p) => fav.has(p.id)).map((p) => [p, dirs[2]])];
  } else {
    const f = folders.find((x) => 'folder:' + x.id === scope);
    if (!f) return null;
    [label, list] = [f.name, originals.filter((p) => p.folder_id === f.id).map(inFolder)];
  }
  const used = new Set();
  const files = list.map(([p, dir]) => {
    const { name: base, ext } = path.parse(p.filename);
    let name = dir + p.filename;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${dir}${base}-${i}${ext}`;
    used.add(name.toLowerCase());
    return { id: p.id, stored: p.stored, src: fileFor(p, 'full'), name, size: p.size || 0 };
  });
  // label 给后台和统计看（中文）；zip 是客户拿到的文件名
  return files.length ? { label, files, zip: scope.startsWith('folder:') ? label : say(g, label) } : null;
}
// 任务的进展记到统计里（摄影师自己的下载不计）
function jobEvent(type) {
  return (j) => {
    if (j.actor_role === 'admin') return;
    q('INSERT INTO events (gallery_id, visitor, type, detail, device) VALUES (?, ?, ?, ?, ?)').run(j.gallery_id, j.visitor, type, `${j.label} · ${j.file_count} 张`, j.device);
  };
}
const jobs = downloads.create({ q, dir: path.join(DATA_DIR, 'downloads'), onStart: jobEvent('zip_start'), onDone: jobEvent('zip'), onFail: (j) => {
  jobEvent('zip_fail')(j);
  // 最近两次都失败才通知，偶尔一次客户自己重试就好
  const last = q("SELECT status FROM download_jobs WHERE gallery_id = ? AND actor_role <> 'admin' AND status <> 'preparing' ORDER BY created_at DESC, rowid DESC LIMIT 2").all(j.gallery_id);
  if (j.actor_role !== 'admin' && last.length === 2 && last.every((x) => x.status === 'failed')) {
    const g = q('SELECT title FROM galleries WHERE id = ?').get(j.gallery_id);
    notices.add(j.gallery_id, 'download_fail', `dlfail:${j.gallery_id}:${new Date().toISOString().slice(0, 10)}`, `${g.title}：客户下载连续失败`, `${j.label}（${j.file_count} 张）：${j.error}`);
  }
} });

// 可以下载哪些：张数、大小、分几卷
app.get('/api/g/:gid/downloads', loadClient, requireAccess, (req, res) => {
  const scopes = ['retouched', 'original', 'favorites', 'all', ...foldersOf(req.gallery.id).map((f) => 'folder:' + f.id)];
  const has = new Set();
  res.json(scopes.map((scope) => {
    const c = collectFiles(req, req.gallery, scope);
    if (!c) return null;
    has.add(scope);
    if (scope === 'all' && !(has.has('retouched') && has.has('original'))) return null;
    return { scope, label: c.label, count: c.files.length, bytes: c.files.reduce((a, f) => a + f.size, 0), parts: jobs.partCount(c.files) };
  }).filter(Boolean));
});
app.post('/api/g/:gid/downloads', loadClient, requireAccess, (req, res) => {
  const scope = String(req.body.scope || '');
  if (!isAdmin(req) && req.actor.role !== 'owner') return res.status(403).json({ error: '亲友链接不能下载' });
  const c = collectFiles(req, req.gallery, scope);
  if (!c) return res.status(404).json({ error: '没有可以下载的照片' });
  try {
    const job = jobs.begin(req.gallery, req.actor, { visitor: isAdmin(req) ? 'admin' : visitorOf(req, res), device: deviceOf(req) }, scope, c);
    res.json(jobs.view(job));
  } catch (e) { console.error(e); res.status(e.status || 500).json({ error: e.status ? e.message : '暂时无法打包，请稍后再试' }); }
});
function loadJob(req, res, next) {
  const job = jobs.get(req.params.job);
  if (!job || job.gallery_id !== req.gallery.id || (!isAdmin(req) && job.actor_id !== req.actor.id)) return res.status(404).json({ error: '找不到这个下载任务' });
  req.job = job;
  next();
}
app.get('/api/g/:gid/downloads/:job', loadClient, requireAccess, loadJob, (req, res) => res.json(jobs.view(req.job)));
app.get('/api/g/:gid/downloads/:job/:part', loadClient, requireAccess, loadJob, (req, res) => {
  const j = req.job;
  if (!['ready', 'done'].includes(j.status) || j.expires_at <= access.NOW()) return res.status(410).send(say(req.gallery, '下载链接已过期，请回到相册重新下载'));
  // 打包之后关了下载、隐藏了文件夹或换了照片：旧的包不能再拿
  const c = collectFiles(req, req.gallery, j.scope);
  if (!c || jobs.fingerprint(j.scope, c.files) !== j.fingerprint) return res.status(c ? 410 : 403).send(say(req.gallery, c ? '照片有更新，请回到相册重新下载' : '没有下载权限'));
  jobs.send(req, res, j, Number(req.params.part), { count: j.actor_role === 'admin' || !isAdmin(req) });
});

// 旧照片补读拍摄时间（只读一次，读不到记为 ''）
async function backfillTakenAt() {
  const rows = q('SELECT * FROM photos WHERE taken_at IS NULL').all();
  const set = q('UPDATE photos SET taken_at = ? WHERE id = ?');
  for (const p of rows) {
    let t = '';
    try { t = exifTakenAt((await sharp(fileFor(p, 'full'), { failOn: 'none' }).metadata()).exif); } catch {}
    set.run(t, p.id);
  }
  if (rows.length) console.log(`已补读 ${rows.length} 张照片的拍摄时间`);
}
backfillTakenAt();
// 第一次升级：旧精修按文件名配对原片，都齐了的算已交付
if (firstWorkflow) for (const { id } of q('SELECT id FROM galleries').all()) { vers.link(id); checkDelivered(id, false); }
// 注销满 30 天的账号：相册、照片、品牌全部清掉
function emptyAccounts() {
  people.cleanup();
  for (const { id } of people.expired()) {
    for (const g of q('SELECT id FROM galleries WHERE account_id = ?').all(id)) { q("UPDATE galleries SET deleted_at = COALESCE(deleted_at, datetime('now')) WHERE id = ?").run(g.id); purge(g.id); }
    fs.rmSync(path.join(DATA_DIR, 'brand', String(id)), { recursive: true, force: true });
    q('DELETE FROM settings WHERE key IN (?, ?)').run(`brand:${id}`, `notify_emails:${id}`);
    q('DELETE FROM accounts WHERE id = ?').run(id);
    console.log(`注销满 30 天，已清除账号 ${id}`);
  }
}
emptyTrash(); setInterval(emptyTrash, 3600e3).unref();
emptyAccounts(); setInterval(emptyAccounts, 3600e3).unref();
limits.cleanup(); setInterval(limits.cleanup, 24 * 3600e3).unref();

app.listen(PORT, () => {
  console.log(`相册已启动：http://localhost:${PORT}/admin`);
});
