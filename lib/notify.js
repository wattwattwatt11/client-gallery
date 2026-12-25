// 通知：站内未读 + 邮件。写进数据库就返回，发邮件在背后进行，失败会重试，不会卡住客户的操作
const nodemailer = require('nodemailer');
const RETRY_MIN = [1, 5, 30, 120, 720]; // 第几次失败后等几分钟再试

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gallery_id TEXT REFERENCES galleries(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      dedupe_key TEXT NOT NULL UNIQUE,   -- 同一件事只会有一条
      title TEXT NOT NULL, body TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')), read_at TEXT,
      email_status TEXT NOT NULL,        -- off 没开邮件 | pending 等待 | sent 已发 | failed 放弃
      email_tries INTEGER DEFAULT 0, email_next TEXT, email_error TEXT
    );
    CREATE INDEX IF NOT EXISTS notif_unread ON notifications (read_at, id);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
}

// accountOf(gid) → 相册属于哪个摄影师；toEnglish 给英文账号翻译
function create({ q, env, accountOf, toEnglish }) {
  const smtp = env.SMTP_HOST ? nodemailer.createTransport({
    host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 465, secure: (Number(env.SMTP_PORT) || 465) === 465,
    requireTLS: env.SMTP_INSECURE !== '1', ignoreTLS: env.SMTP_INSECURE === '1',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
  }) : null;
  const setting = (k, def = '') => q('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? def;
  const setSetting = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, v);
  const keyFor = (aid) => (aid === 1 ? 'notify_emails' : `notify_emails:${aid}`);
  // 没有设定过的摄影师，默认寄到注册的邮箱
  const recipients = (a) => (setting(keyFor(a.id), a.id === 1 ? '' : a.email)).split(/[\s,;，；]+/).filter(Boolean);
  const setRecipients = (aid, list) => setSetting(keyFor(aid), list.join(','));
  const siteUrl = () => env.SITE_URL || setting('site_url');
  const send = (to, subject, text) => smtp.sendMail({ from: env.SMTP_FROM || env.SMTP_USER, to, subject: subject.replace(/[\r\n]+/g, ' '), text });
  function mail(n, a) {
    const en = a.lang === 'en', t = (x) => (en ? toEnglish(x) : x);
    return send(recipients(a), t(n.title), t(n.body || n.title) + (siteUrl() ? `\n\n${en ? 'Open your galleries: ' : '打开后台：'}${siteUrl()}/admin${n.gallery_id ? '#' + n.gallery_id : ''}` : ''));
  }

  // delay：等几分钟再寄，让客户连续写的备注合并成一封
  function add(gid, type, key, title, body = '', delay = 0) {
    try {
      const on = smtp && recipients(accountOf(gid)).length;
      const r = q(`INSERT INTO notifications (gallery_id, type, dedupe_key, title, body, email_status, email_next) VALUES (?, ?, ?, ?, ?, ?, datetime('now', ?))
        ON CONFLICT (dedupe_key) DO UPDATE SET body = excluded.body WHERE notifications.email_status IN ('pending', 'off') AND notifications.read_at IS NULL`)
        .run(gid, type, key, title, body, on ? 'pending' : 'off', `+${delay} minutes`);
      if (on && r.changes) setImmediate(flush);
    } catch (e) { console.error('通知失败', e.message); }
  }
  let busy = false;
  async function flush() {
    if (busy || !smtp) return;
    busy = true;
    try {
      for (const n of q("SELECT * FROM notifications WHERE email_status = 'pending' AND email_next <= datetime('now') ORDER BY id LIMIT 20").all()) {
        try {
          const a = accountOf(n.gallery_id);
          if (a.status === 'active' && recipients(a).length) await mail(n, a);
          q("UPDATE notifications SET email_status = 'sent', email_tries = email_tries + 1, email_error = NULL WHERE id = ?").run(n.id);
        } catch (e) {
          console.error('邮件发送失败', e.message);
          const wait = RETRY_MIN[n.email_tries];
          q(`UPDATE notifications SET email_status = ?, email_tries = email_tries + 1, email_next = datetime('now', ?), email_error = ? WHERE id = ?`)
            .run(wait ? 'pending' : 'failed', `+${wait || 0} minutes`, String(e.message).slice(0, 200), n.id);
        }
      }
    } finally { busy = false; }
  }
  setInterval(flush, 30e3).unref(); flush();
  return { add, setting, setSetting, recipients, setRecipients, ready: !!smtp, send,
    test: (a) => mail({ title: '相册通知测试', body: '收到这封邮件，代表通知已经设置好了。' }, a) };
}
module.exports = { migrate, create };
