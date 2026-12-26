// 摄影师账号：注册、邮箱验证、登录、忘记密码、空间上限。
// 1 号账号是站长（用 .env 的 ADMIN_PASSWORD 登录），升级前的相册全部属于它
const crypto = require('node:crypto');
const { hashPassword, verifyPassword } = require('./access');

const OWNER = 1, GB = 1e9, SESSION_DAYS = 90, CLOSE_DAYS = 30;
const EMAIL_RE = /^[^\s@<>"',;()\\]+@[^\s@<>"',;()\\]+\.[^\s@<>"',;()\\]+$/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const secret = () => crypto.randomBytes(32).toString('base64url');

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',
      lang TEXT NOT NULL DEFAULT 'zh',
      status TEXT NOT NULL DEFAULT 'pending',  -- pending 等验证邮箱 | active | suspended 站长停用 | closed 自己注销，30 天后清除
      quota_bytes INTEGER,                     -- NULL = 不限
      created_at TEXT DEFAULT (datetime('now')),
      terms_at TEXT, last_login_at TEXT, closed_at TEXT
    );
    INSERT OR IGNORE INTO accounts (id, status) VALUES (${OWNER}, 'active');
    -- 只存指纹，数据库外流也不能拿来登录
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      tag TEXT NOT NULL DEFAULT '',            -- 站长改了 ADMIN_PASSWORD 后，旧的登录失效
      created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_tokens (
      hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,                      -- verify | reset
      expires_at TEXT NOT NULL
    );
  `);
  // 旧版本新增的相册没有这一栏，默认归站长
  if (!db.prepare('PRAGMA table_info(galleries)').all().some((c) => c.name === 'account_id')) db.exec(`ALTER TABLE galleries ADD COLUMN account_id INTEGER NOT NULL DEFAULT ${OWNER}`);
  db.exec('CREATE INDEX IF NOT EXISTS galleries_account ON galleries (account_id)');
}

function create({ q, setting, setSetting, limits, adminPassword, key }) {
  const ownerTag = crypto.createHmac('sha256', key).update('owner:' + adminPassword).digest('hex').slice(0, 24);
  const byId = (id) => q('SELECT * FROM accounts WHERE id = ?').get(id);
  const byEmail = (email) => q('SELECT * FROM accounts WHERE email = ?').get(email);
  const normEmail = (v) => { const e = String(v ?? '').trim().toLowerCase(); return e.length <= 200 && EMAIL_RE.test(e) ? e : null; };
  const badPassword = (v) => (typeof v !== 'string' || v.length < 8 ? '密码至少 8 位' : v.length > 200 ? '密码太长' : null);

  // ---------- 登录状态 ----------
  function open(id) {
    const token = secret();
    q("INSERT INTO sessions (hash, account_id, tag, expires_at) VALUES (?, ?, ?, datetime('now', ?))").run(sha(token), id, id === OWNER ? ownerTag : '', `+${SESSION_DAYS} days`);
    q("UPDATE accounts SET last_login_at = datetime('now') WHERE id = ?").run(id);
    return token;
  }
  function session(token) {
    if (typeof token !== 'string' || token.length !== 43) return null;
    const a = q("SELECT a.*, s.tag FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.hash = ? AND s.expires_at > datetime('now')").get(sha(token));
    return a && a.status === 'active' && (a.id !== OWNER || a.tag === ownerTag) ? a : null;
  }
  const close = (token) => q('DELETE FROM sessions WHERE hash = ?').run(sha(token));
  const closeAll = (id, except) => q('DELETE FROM sessions WHERE account_id = ? AND hash <> ?').run(id, except ? sha(except) : '');

  const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
  let dummy; // 邮箱不存在时也花一样的时间，猜不出谁注册过
  // 邮箱留空 = 站长
  async function check(email, password) {
    const a = email ? byEmail(email) : byId(OWNER);
    if (a?.id === OWNER) return typeof password === 'string' && same(password, adminPassword) ? a : null;
    const ok = await verifyPassword(String(password ?? '').slice(0, 200), a?.password_hash || (dummy ??= await hashPassword('x')));
    return ok && a?.password_hash ? a : null;
  }

  // ---------- 一次性链接 ----------
  function token(id, kind) {
    const t = secret();
    q('DELETE FROM account_tokens WHERE account_id = ? AND kind = ?').run(id, kind);
    q("INSERT INTO account_tokens (hash, account_id, kind, expires_at) VALUES (?, ?, ?, datetime('now', ?))").run(sha(t), id, kind, kind === 'reset' ? '+1 hour' : '+2 days');
    return t;
  }
  function redeem(t, kind) {
    const r = q("DELETE FROM account_tokens WHERE hash = ? AND kind = ? AND expires_at > datetime('now') RETURNING account_id").get(sha(t), kind);
    return r ? byId(r.account_id) : null;
  }

  // ---------- 空间 ----------
  const used = (id) => q('SELECT COALESCE(SUM(d.bytes), 0) AS n FROM deliverables d JOIN galleries g ON g.id = d.gallery_id WHERE g.account_id = ?').get(id).n
    + q("SELECT COALESCE(SUM(j.bytes), 0) AS n FROM video_jobs j JOIN galleries g ON g.id = j.gallery_id WHERE g.account_id = ? AND j.status <> 'failed'").get(id).n; // 正在上传的影片先占位
  const room = (a) => (a.quota_bytes == null ? Infinity : a.quota_bytes - used(a.id));

  // ---------- 平台设定 ----------
  const platform = () => ({
    signup: setting('signup') === 'open', site_name: setting('site_name') || 'Watt Gallery', site_email: setting('site_email'), site_url: process.env.SITE_URL || setting('site_url'),
    max_accounts: Number(setting('max_accounts')) || 20, quota_gb: Number(setting('quota_gb')) || 3, demo: setting('demo_token'),
  });
  // 自己注销的还占着空间，30 天后才让出名额
  const seats = () => { const n = q('SELECT COUNT(*) AS n FROM accounts WHERE id <> ?').get(OWNER).n; return Math.max(0, platform().max_accounts - n); };
  const signupOpen = () => platform().signup && seats() > 0;

  function cleanup() {
    q("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
    q("DELETE FROM account_tokens WHERE expires_at <= datetime('now')").run();
    // 7 天都没验证邮箱的，把名额让出来
    q("DELETE FROM accounts WHERE status = 'pending' AND id <> ? AND created_at < datetime('now', '-7 days')").run(OWNER);
  }
  const expired = () => q("SELECT id FROM accounts WHERE status = 'closed' AND id <> ? AND closed_at < datetime('now', ?)").all(OWNER, `-${CLOSE_DAYS} days`);

  return { byId, byEmail, normEmail, badPassword, open, session, close, closeAll, check, token, redeem, used, room, platform, seats, signupOpen, cleanup, expired, hashPassword, setSetting };
}
module.exports = { migrate, create, OWNER, GB, CLOSE_DAYS };
