// 访问权限：链接有效期 / 撤销、密码哈希、输错限速、主客户与亲友两种身份、操作记录
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

const newToken = () => crypto.randomBytes(12).toString('base64url');
const scryptOpts = { N: 16384, r: 8, p: 1 };
const encode = (salt, key) => `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return encode(salt, await scrypt(String(pw), salt, 32, scryptOpts));
}
async function verifyPassword(pw, stored) {
  const [kind, salt, key] = String(stored).split('$');
  if (kind !== 'scrypt' || !key) return false;
  const expect = Buffer.from(key, 'base64url');
  const got = await scrypt(String(pw), Buffer.from(salt, 'base64url'), expect.length, scryptOpts);
  return crypto.timingSafeEqual(got, expect);
}

function migrate(db) {
  const cols = () => db.prepare('PRAGMA table_info(galleries)').all().map((c) => c.name);
  const had = cols();
  const add = (name, def) => { if (!had.includes(name)) db.exec(`ALTER TABLE galleries ADD COLUMN ${name} ${def}`); };
  db.exec('PRAGMA secure_delete = ON'); // 旧的明文密码被覆盖后，不在数据库文件里留痕迹
  db.exec('BEGIN');
  try {
    add('link_enabled', 'INTEGER DEFAULT 1');
    add('password_hash', "TEXT DEFAULT ''");
    add('password_enc', "TEXT DEFAULT ''"); // 加密后的密码，只给摄影师自己在后台查看；核对密码只用 password_hash
    add('expires_at', 'TEXT');            // UTC；NULL = 永久
    add('revoked_at', 'TEXT');
    add('allow_view', 'INTEGER DEFAULT 1');
    add('allow_download_original', 'INTEGER DEFAULT 1');
    add('allow_download_retouched', 'INTEGER DEFAULT 1');
    add('allow_select', 'INTEGER DEFAULT 1');
    if (!had.includes('allow_download_original')) {
      db.exec('UPDATE galleries SET allow_download_original = allow_download, allow_download_retouched = allow_download');
    }
    db.exec(`
      -- 每个相册一条主客户链接（owner），可另加多条亲友链接（guest）。token 就是网址最后一段
      CREATE TABLE IF NOT EXISTS gallery_actors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner', 'guest')),
        name TEXT NOT NULL DEFAULT '',
        token TEXT NOT NULL UNIQUE,
        revoked_at TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS actors_g ON gallery_actors (gallery_id);
      -- 亲友的建议，不影响主客户的正式选片
      CREATE TABLE IF NOT EXISTS suggestions (
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
        actor_id INTEGER NOT NULL REFERENCES gallery_actors(id) ON DELETE CASCADE,
        note TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (photo_id, actor_id)
      );
      -- 操作记录：谁在什么时候做了什么。actor_name 存当时的名字，链接删掉后仍看得懂
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        actor_id INTEGER,
        actor_role TEXT NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        photo_id INTEGER,
        before TEXT, after TEXT,
        device TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS audit_g ON audit (gallery_id, id);
      -- 输密码的尝试；ip_key 是加密后的代号，不存 IP 本身
      CREATE TABLE IF NOT EXISTS auth_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        ip_key TEXT NOT NULL,
        ok INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS attempts_scope ON auth_attempts (scope, created_at);
      -- 旧相册：原来的链接直接成为主客户链接，已发出去的网址继续可用
      INSERT INTO gallery_actors (gallery_id, role, name, token)
        SELECT id, 'owner', '主客户', id FROM galleries g
        WHERE NOT EXISTS (SELECT 1 FROM gallery_actors a WHERE a.gallery_id = g.id AND a.role = 'owner');
    `);
    for (const [table, col] of [['favorites', 'actor_id'], ['revisions', 'actor_id']]) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} INTEGER`);
    }
    // 明文密码 → 哈希。password 栏改填随机值而不是清空：万一退回旧版本，相册会锁住，而不是变成公开
    for (const g of db.prepare("SELECT id, password FROM galleries WHERE password <> '' AND password_hash = ''").all()) {
      const salt = crypto.randomBytes(16);
      db.prepare('UPDATE galleries SET password_hash = ?, password = ? WHERE id = ?')
        .run(encode(salt, crypto.scryptSync(g.password, salt, 32, scryptOpts)), 'locked-' + newToken(), g.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // 日志文件里也不留明文
}

const NOW = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// 链接目前能不能用；返回 null 表示可以
function linkProblem(g) {
  if (!g.link_enabled || g.revoked_at) return { status: 410, error: 'revoked', message: '这个链接已经停用，请联系摄影师' };
  if (g.expires_at && g.expires_at <= NOW()) return { status: 410, error: 'expired', message: '这个链接已经过期，请联系摄影师延长' };
  if (!g.allow_view) return { status: 403, error: 'closed', message: '相册还没开放，请稍后再来' };
  return null;
}

// 输错限速
// 登录和账号：同一来源 15 分钟内错 5 次就锁，每错一次多等一会儿；total 是所有来源合计一小时的上限
// 相册密码：打错几次都能马上再试，不锁。只挡机器乱猜：perMinute 是同一来源一分钟内的上限，人打不了那么快
function limiter(q, secret) {
  // 只有本机的 cloudflared 转发时才相信这个标头，否则任何人都能伪造来源
  const ipOf = (req) => {
    const remote = req.socket.remoteAddress || '';
    return /^(::1|127\.|::ffff:127\.)/.test(remote) && req.get('cf-connecting-ip') || remote;
  };
  const keyOf = (req) => crypto.createHmac('sha256', secret).update('ip:' + ipOf(req)).digest('base64url').slice(0, 16);
  const count = (scope, since, ip) => q(`SELECT COUNT(*) AS n FROM auth_attempts WHERE scope = ? AND ok = 0
    AND created_at > datetime('now', ?) ${ip ? 'AND ip_key = ?' : ''}`).get(...(ip ? [scope, since, ip] : [scope, since])).n;
  return {
    // 先记一次失败再验证密码，同时发很多请求也绕不过
    begin(req, scope, { total = 0, perMinute = 0 } = {}) {
      const ip = keyOf(req);
      const mine = count(scope, '-15 minutes', ip);
      if (perMinute ? count(scope, '-1 minute', ip) >= perMinute : mine >= 5 || (total && count(scope, '-1 hour') >= total)) return { blocked: true };
      q('INSERT INTO auth_attempts (scope, ip_key) VALUES (?, ?)').run(scope, ip);
      return {
        ok: () => { q('DELETE FROM auth_attempts WHERE scope = ? AND ip_key = ? AND ok = 0').run(scope, ip); q('INSERT INTO auth_attempts (scope, ip_key, ok) VALUES (?, ?, 1)').run(scope, ip); },
        fail: () => new Promise((r) => setTimeout(r, perMinute ? 300 : Math.min(4000, 300 * 2 ** mine))),
      };
    },
    // 单纯限制次数（注册、寄信）：一小时内同一来源最多 max 次
    tooMany(req, scope, max, who = keyOf(req)) {
      if (count(scope, '-1 hour', who) >= max) return true;
      q('INSERT INTO auth_attempts (scope, ip_key) VALUES (?, ?)').run(scope, who);
      return false;
    },
    // 数据库里不留邮箱原文
    alias: (text) => crypto.createHmac('sha256', secret).update('id:' + text).digest('base64url').slice(0, 16),
    cleanup: () => q("DELETE FROM auth_attempts WHERE created_at < datetime('now', '-30 days')").run(),
  };
}

module.exports = { migrate, hashPassword, verifyPassword, linkProblem, limiter, newToken, NOW };
