// 登录、注册、账号设定和站长的平台管理
const accounts = require('./accounts');
const site = require('./site');
const { OWNER, GB } = accounts;

module.exports = function ({ app, q, people, notices, limits, requireAdmin, me, DATA_DIR }) {
  const fs = require('node:fs');
  const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  const langOf = (req) => (req.body?.lang === 'en' ? 'en' : 'zh');
  const cookie = (req, res, token) => res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 864e5 * 90 });
  const busy = (res) => res.status(429).json({ error: '太频繁了，请一小时后再试' });
  const ready = () => notices.ready && !!people.platform().site_url && !!people.platform().site_email;
  const open = () => ready() && people.signupOpen();
  const mail = (a, kind, link) => {
    const { site_name, site_email } = people.platform(), m = site.mails[a.lang === 'en' ? 'en' : 'zh'][kind]({ name: a.name, site: site_name, link });
    return notices.send(a.email, m[0], `${m[1]}\n\n${site_name}\n${site_email}`);
  };
  const linkFor = (a, kind) => `${people.platform().site_url}/${kind}#${people.token(a.id, kind)}`; // 放在 # 后面，不会进到任何访问记录

  // ---------- 登录 ----------
  app.post('/api/admin/login', async (req, res) => {
    const raw = text(req.body.email, 200), email = raw ? people.normEmail(raw) : '';
    if (email === null) return res.status(400).json({ error: '邮箱格式不对' });
    const t = limits.begin(req, email ? 'login:' + limits.alias(email) : 'admin', { total: email ? 100 : 0 });
    // 换着邮箱一直猜的，也按来源限制
    if (t.blocked || limits.tooMany(req, 'login-ip', 60)) return res.status(429).json({ error: '输错太多次，请 15 分钟后再试' });
    const a = await people.check(email, req.body.password);
    if (!a) { await t.fail(); return res.status(401).json({ error: email ? '邮箱或密码不对' : '密码错误' }); }
    t.ok();
    if (a.status === 'pending') return res.status(403).json({ error: '请先到邮箱点确认链接，再回来登录', code: 'unverified' });
    if (a.status !== 'active') return res.status(403).json({ error: a.status === 'closed' ? '这个账号已经注销，30 天内可以联系我们恢复' : '这个账号已经停用，请联系我们' });
    cookie(req, res, people.open(a.id)).json({ ok: true });
  });
  app.post('/api/admin/logout', (req, res) => { people.close(req.cookies.sid); res.clearCookie('sid').json({ ok: true }); });
  app.get('/api/admin/me', (req, res) => {
    const a = me(req);
    res.json(a ? { admin: true, platform: a.id === OWNER, name: a.name, email: a.email, used: people.used(a.id), quota: a.quota_bytes, site_name: people.platform().site_name } : { admin: false, signup: open(), forgot: notices.ready, site_name: people.platform().site_name });
  });

  // ---------- 注册 ----------
  app.post('/api/account/signup', async (req, res) => {
    if (!open()) return res.status(403).json({ error: '目前没有开放注册' });
    const email = people.normEmail(req.body.email), name = text(req.body.name, 60), bad = people.badPassword(req.body.password);
    if (!name) return res.status(400).json({ error: '请填写工作室名称' });
    if (!email) return res.status(400).json({ error: '邮箱格式不对' });
    if (bad) return res.status(400).json({ error: bad });
    if (req.body.terms !== true) return res.status(400).json({ error: '请先阅读并同意服务条款和隐私政策' });
    if (limits.tooMany(req, 'signup', 5) || limits.tooMany(req, 'signup-mail', 3, limits.alias(email)) || limits.tooMany(req, 'signup-all', 100, 'all')) return busy(res);
    const hash = await people.hashPassword(req.body.password);
    let a = people.byEmail(email);
    try {
      // 不管这个邮箱有没有注册过，画面上的回答都一样，只有邮箱的主人知道
      if (a && a.status !== 'pending') await mail(a, 'exists', `${people.platform().site_url}/forgot`);
      else {
        if (a) q("UPDATE accounts SET name = ?, password_hash = ?, lang = ?, terms_at = datetime('now') WHERE id = ?").run(name, hash, langOf(req), a.id);
        else q("INSERT INTO accounts (email, name, password_hash, lang, quota_bytes, terms_at) VALUES (?, ?, ?, ?, ?, datetime('now'))").run(email, name, hash, langOf(req), Math.round(people.platform().quota_gb * GB));
        a = people.byEmail(email);
        await mail(a, 'verify', linkFor(a, 'verify'));
      }
    } catch (e) { console.error('注册邮件没寄出', e.message); return res.status(502).json({ error: '确认邮件没寄出去，请稍后再试' }); }
    res.json({ ok: true });
  });
  // 除了链接还要输入密码：别人拿你的邮箱抢先注册，你点了链接也不会替他开通
  app.post('/api/account/verify', async (req, res) => {
    const t = limits.begin(req, 'verify');
    if (t.blocked) return res.status(429).json({ error: '输错太多次，请 15 分钟后再试' });
    const row = q("SELECT a.* FROM account_tokens t JOIN accounts a ON a.id = t.account_id WHERE t.hash = ? AND t.kind = 'verify' AND t.expires_at > datetime('now')").get(require('node:crypto').createHash('sha256').update(String(req.body.token)).digest('hex'));
    if (!row) { await t.fail(); return res.status(410).json({ error: '这个链接已经用过或过期了，请重新申请' }); }
    if (!await people.check(row.email, req.body.password)) { await t.fail(); return res.status(401).json({ error: '密码不对。忘了的话，可以用「忘记密码」重新设定' }); }
    t.ok();
    if (!people.redeem(req.body.token, 'verify')) return res.status(410).json({ error: '这个链接已经用过或过期了，请重新申请' });
    activate(row);
    cookie(req, res, people.open(row.id)).json({ ok: true });
  });
  function activate(a) {
    if (a.status !== 'pending') return;
    q("UPDATE accounts SET status = 'active' WHERE id = ?").run(a.id);
    notices.setSetting(`brand:${a.id}`, JSON.stringify({ name: a.name, email: a.email, lang: a.lang }));
    notices.add(null, 'signup', `signup:${a.id}`, `新摄影师注册：${a.name}`, a.email);
  }
  app.post('/api/account/resend', async (req, res) => {
    const email = people.normEmail(req.body.email);
    if (!email) return res.status(400).json({ error: '邮箱格式不对' });
    if (!ready()) return res.status(403).json({ error: '服务器还没有设置发信邮箱' });
    if (limits.tooMany(req, 'signup', 5) || limits.tooMany(req, 'signup-mail', 3, limits.alias(email))) return busy(res);
    const a = people.byEmail(email);
    if (a?.status === 'pending') mail(a, 'verify', linkFor(a, 'verify')).catch((e) => console.error('邮件没寄出', e.message));
    res.json({ ok: true });
  });

  // ---------- 忘记密码 ----------
  app.post('/api/account/forgot', async (req, res) => {
    const email = people.normEmail(req.body.email);
    if (!email) return res.status(400).json({ error: '邮箱格式不对' });
    if (!ready()) return res.status(403).json({ error: '服务器还没有设置发信邮箱' });
    if (limits.tooMany(req, 'forgot', 10) || limits.tooMany(req, 'forgot-mail', 3, limits.alias(email))) return busy(res);
    const a = people.byEmail(email);
    if (a && a.id !== OWNER && ['active', 'pending'].includes(a.status)) mail(a, 'reset', linkFor(a, 'reset')).catch((e) => console.error('邮件没寄出', e.message));
    res.json({ ok: true });
  });
  app.post('/api/account/reset', async (req, res) => {
    const bad = people.badPassword(req.body.password);
    if (bad) return res.status(400).json({ error: bad });
    if (limits.tooMany(req, 'reset', 20)) return busy(res);
    const hash = await people.hashPassword(req.body.password), a = people.redeem(req.body.token, 'reset');
    if (!a || !['active', 'pending'].includes(a.status)) return res.status(410).json({ error: '这个链接已经用过或过期了，请重新申请' });
    q('UPDATE accounts SET password_hash = ? WHERE id = ?').run(hash, a.id);
    people.closeAll(a.id); activate(a);
    res.json({ ok: true });
  });

  // ---------- 我的账号 ----------
  app.put('/api/admin/account', requireAdmin, async (req, res) => {
    const a = req.account, b = req.body;
    if ('lang' in b) q('UPDATE accounts SET lang = ? WHERE id = ?').run(langOf(req), a.id);
    if (b.password) {
      if (a.id === OWNER) return res.status(400).json({ error: '站长密码要在服务器上更改' });
      const bad = people.badPassword(b.password); if (bad) return res.status(400).json({ error: bad });
      const t = limits.begin(req, 'pw:' + a.id);
      if (t.blocked) return res.status(429).json({ error: '输错太多次，请 15 分钟后再试' });
      if (!await people.check(a.email, b.current)) { await t.fail(); return res.status(403).json({ error: '目前的密码不对' }); }
      t.ok();
      q('UPDATE accounts SET password_hash = ? WHERE id = ?').run(await people.hashPassword(b.password), a.id);
      people.closeAll(a.id, req.cookies.sid); // 其他设备都要重新登录
    }
    res.json({ ok: true });
  });
  app.post('/api/admin/account/close', requireAdmin, async (req, res) => {
    const a = req.account;
    if (a.id === OWNER) return res.status(400).json({ error: '站长账号不能注销' });
    const t = limits.begin(req, 'pw:' + a.id);
    if (t.blocked) return res.status(429).json({ error: '输错太多次，请 15 分钟后再试' });
    if (!await people.check(a.email, req.body.password)) { await t.fail(); return res.status(403).json({ error: '目前的密码不对' }); }
    t.ok();
    q("UPDATE accounts SET status = 'closed', closed_at = datetime('now') WHERE id = ?").run(a.id);
    people.closeAll(a.id);
    notices.add(null, 'signup', `closed:${a.id}:${Date.now()}`, `摄影师注销了账号：${a.name}`, a.email);
    res.clearCookie('sid').json({ ok: true });
  });

  // ---------- 平台管理（只有站长）----------
  const requireOwner = (req, res, next) => (me(req)?.id === OWNER ? next() : res.status(me(req) ? 403 : 401).json({ error: me(req) ? '只有站长可以使用' : '请先登录' }));
  app.get('/api/platform', requireOwner, (req, res) => {
    const disk = fs.statfsSync(DATA_DIR), p = people.platform();
    res.json({
      ...p, demo: p.demo ? `${req.protocol}://${req.get('host')}/g/${p.demo}` : '', smtp_ready: notices.ready, open: open(), free: disk.bavail * disk.bsize, owner_email: people.byId(OWNER).email || '',
      accounts: q("SELECT id, name, email, status, quota_bytes, created_at, last_login_at, (SELECT COUNT(*) FROM galleries g WHERE g.account_id = accounts.id AND g.deleted_at IS NULL) AS galleries FROM accounts WHERE id <> ? ORDER BY id DESC").all(OWNER).map((a) => ({ ...a, used: people.used(a.id) })),
    });
  });
  app.put('/api/platform', requireOwner, (req, res) => {
    const b = req.body, set = {};
    if ('site_name' in b) { set.site_name = text(b.site_name, 40); if (!set.site_name) return res.status(400).json({ error: '请填写平台名称' }); }
    if ('site_email' in b) { set.site_email = b.site_email ? people.normEmail(b.site_email) : ''; if (set.site_email === null) return res.status(400).json({ error: '邮箱格式不对' }); }
    if ('max_accounts' in b) { const n = Number(b.max_accounts); if (!Number.isInteger(n) || n < 1 || n > 10000) return res.status(400).json({ error: '名额要在 1 到 10000 之间' }); set.max_accounts = String(n); }
    if ('quota_gb' in b) { const n = Number(b.quota_gb); if (!(n >= 0.1 && n <= 10000)) return res.status(400).json({ error: '空间要在 0.1 到 10000 GB 之间' }); set.quota_gb = String(n); }
    if ('demo' in b) {
      const m = /(?:\/g\/)?([\w-]{16})\/?$/.exec(String(b.demo || '').trim());
      if (b.demo && !(m && q("SELECT 1 FROM gallery_actors x JOIN galleries g ON g.id = x.gallery_id WHERE x.token = ? AND x.role = 'owner' AND x.revoked_at IS NULL AND g.account_id = ? AND g.password_hash = ''").get(m[1], OWNER))) return res.status(400).json({ error: '找不到这个相册。请贴上你自己相册的主客户链接，而且不能有密码' });
      set.demo_token = b.demo ? m[1] : '';
    }
    if ('owner_email' in b) {
      const e = b.owner_email ? people.normEmail(b.owner_email) : null;
      if (b.owner_email && !e) return res.status(400).json({ error: '邮箱格式不对' });
      if (e && (people.byEmail(e)?.id ?? OWNER) !== OWNER) return res.status(409).json({ error: '这个邮箱已经注册过了' });
      q('UPDATE accounts SET email = ? WHERE id = ?').run(e, OWNER);
    }
    for (const [k, v] of Object.entries(set)) notices.setSetting(k, v);
    notices.setSetting('site_url', `${req.protocol}://${req.get('host')}`);
    if ('signup' in b) {
      if (b.signup && !notices.ready) return res.status(400).json({ error: '服务器还没有设置发信邮箱，注册的人收不到确认邮件，所以还不能开放' });
      if (b.signup && !people.platform().site_email) return res.status(400).json({ error: '请先填写联系邮箱，条款和隐私政策里会用到' });
      notices.setSetting('signup', b.signup ? 'open' : 'closed');
    }
    res.json({ ok: true });
  });
  app.patch('/api/platform/accounts/:id', requireOwner, (req, res) => {
    const a = people.byId(Number(req.params.id) || 0), b = req.body;
    if (!a || a.id === OWNER) return res.status(404).json({ error: '找不到这个账号' });
    if ('quota_gb' in b) { const n = Number(b.quota_gb); if (!(n >= 0.1 && n <= 10000)) return res.status(400).json({ error: '空间要在 0.1 到 10000 GB 之间' }); q('UPDATE accounts SET quota_bytes = ? WHERE id = ?').run(Math.round(n * GB), a.id); }
    if (b.status === 'suspended' && a.status === 'active') { q("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(a.id); people.closeAll(a.id); }
    if (b.status === 'active' && ['suspended', 'closed'].includes(a.status)) q("UPDATE accounts SET status = 'active', closed_at = NULL WHERE id = ?").run(a.id);
    res.json({ ok: true });
  });

  // ---------- 公开页面 ----------
  const show = (name) => (req, res) => {
    const p = people.platform();
    if (['zh', 'en'].includes(req.query.lang)) res.cookie('admin_lang', req.query.lang, { sameSite: 'lax', maxAge: 31536e6 });
    const lang = ['zh', 'en'].includes(req.query.lang) ? req.query.lang : ['zh', 'en'].includes(req.cookies.admin_lang) ? req.cookies.admin_lang : req.acceptsLanguages('zh', 'en') === 'zh' ? 'zh' : 'en';
    res.set({ 'Cache-Control': 'no-cache', Vary: 'Cookie, Accept-Language', 'Content-Security-Policy': "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" })
      .type('html').send(site.render(name, { ...p, lang, open: open(), seats: people.seats(), photos: name === 'home' ? demoPhotos(p.demo) : [], path: req.path }));
  };
  // 首页的照片只来自站长指定的示范相册
  function demoPhotos(token) {
    const g = token && q("SELECT g.* FROM gallery_actors a JOIN galleries g ON g.id = a.gallery_id WHERE a.token = ? AND a.revoked_at IS NULL AND g.deleted_at IS NULL AND g.password_hash = '' AND g.account_id = ?").get(token, OWNER);
    if (!g || require('./access').linkProblem(g)) return [];
    const list = q("SELECT p.id, p.width, p.height, substr(p.stored, 1, 8) AS v FROM photos p LEFT JOIN folders f ON f.id = p.folder_id WHERE p.gallery_id = ? AND p.kind <> 'video' AND COALESCE(f.hidden, 0) = 0 AND (p.set_name = 'original' OR ?) ORDER BY p.id = ? DESC, p.set_name = 'retouched' DESC, p.id LIMIT 18").all(g.id, g.offer_retouch ? 1 : 0, g.cover_photo_id || 0);
    return list.map((p) => ({ src: `/i/${token}/${p.id}/`, v: p.v, w: p.width, h: p.height }));
  }
  // 还没开放注册时，网址首页照旧进后台；站长可以从 /home 先看首页
  app.get('/', (req, res) => (open() ? show('home')(req, res) : res.redirect('/admin')));
  app.get('/home', (req, res) => (open() || me(req)?.id === OWNER ? show('home')(req, res) : res.redirect('/admin')));
  for (const n of ['signup', 'forgot', 'reset', 'verify', 'terms', 'privacy']) app.get('/' + n, show(n));
};
