// 工作流程：选片 / 精修 / 微调三种状态、每轮提交的快照、备注对话、首页待办
function migrate(db) {
  const had = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const g = had('galleries'), r = had('revisions');
  const first = !g.includes('selection_locked_at');
  db.exec('BEGIN');
  try {
    for (const c of ['selection_locked_at', 'change_requested_at', 'delivered_at', 'archived_at', 'deleted_at']) if (!g.includes(c)) db.exec(`ALTER TABLE galleries ADD COLUMN ${c} TEXT`);
    if (!g.includes('change_request_note')) db.exec("ALTER TABLE galleries ADD COLUMN change_request_note TEXT DEFAULT ''");
    if (!g.includes('link_before_delete')) db.exec('ALTER TABLE galleries ADD COLUMN link_before_delete INTEGER');
    // open 待处理 | working 处理中 | updated 已更新，待客户确认 | confirmed 客户已确认 | declined 无法处理
    if (!r.includes('status')) db.exec("ALTER TABLE revisions ADD COLUMN status TEXT DEFAULT 'open'");
    if (!r.includes('version')) db.exec('ALTER TABLE revisions ADD COLUMN version INTEGER');            // 针对哪一版提出
    if (!r.includes('resolved_version')) db.exec('ALTER TABLE revisions ADD COLUMN resolved_version INTEGER');
    if (!r.includes('prev_status')) db.exec('ALTER TABLE revisions ADD COLUMN prev_status TEXT');       // 再次标记前的状态，取消标记时还原
    db.exec(`
      -- 每次提交存一份，之后不再改动。照片删掉后 filename 仍看得懂
      CREATE TABLE IF NOT EXISTS rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('selection', 'tweak')),
        number INTEGER NOT NULL,
        submitted_at TEXT,               -- NULL = 客户没提交，摄影师直接归档
        actor_id INTEGER, actor_name TEXT DEFAULT '',
        closed_at TEXT,                  -- 解锁或归档的时间
        UNIQUE (gallery_id, kind, number)
      );
      CREATE TABLE IF NOT EXISTS round_items (
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        photo_id INTEGER NOT NULL, filename TEXT NOT NULL,
        version INTEGER, note TEXT DEFAULT '', status TEXT,
        PRIMARY KEY (round_id, photo_id)
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('selection', 'tweak')),
        role TEXT NOT NULL,              -- owner 客户 | admin 摄影师 | system 自动
        name TEXT DEFAULT '', body TEXT NOT NULL, version INTEGER,
        created_at TEXT DEFAULT (datetime('now')),
        read_at TEXT                     -- 摄影师已读
      );
      CREATE INDEX IF NOT EXISTS messages_g ON messages (gallery_id, photo_id, id);
      -- 备选 / 排除，只给客户自己整理用；「确定」就是 favorites
      CREATE TABLE IF NOT EXISTS marks (
        gallery_id TEXT NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
        photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
        mark TEXT NOT NULL CHECK (mark IN ('maybe', 'no')),
        note TEXT DEFAULT ''             -- 从「确定」移过来时保留备注
      );
      -- 旧版本只写 done_at；以它为准补上状态
      UPDATE revisions SET status = 'updated' WHERE done_at IS NOT NULL AND status IN ('open', 'working');
      UPDATE revisions SET status = 'open' WHERE done_at IS NULL AND status NOT IN ('open', 'working');
      UPDATE revisions SET version = (SELECT CASE WHEN revisions.done_at IS NULL THEN p.version ELSE MAX(p.version - 1, 1) END FROM photos p WHERE p.id = photo_id) WHERE version IS NULL;
      DELETE FROM marks WHERE EXISTS (SELECT 1 FROM favorites f WHERE f.photo_id = marks.photo_id);
      UPDATE galleries SET selection_locked_at = NULL WHERE submitted_at IS NULL;
    `);
    // 已提交但没有快照的（升级前，或退回旧版期间提交的）补一份
    for (const [kind, col, items] of [
      ['selection', 'submitted_at', 'SELECT f.photo_id, p.filename, p.version, f.note, NULL AS status FROM favorites f JOIN photos p ON p.id = f.photo_id WHERE f.gallery_id = ?'],
      ['tweak', 'revision_submitted_at', 'SELECT r.photo_id, p.filename, r.version, r.note, r.status FROM revisions r JOIN photos p ON p.id = r.photo_id WHERE r.gallery_id = ?'],
    ]) {
      for (const x of db.prepare(`SELECT id, ${col} AS at FROM galleries g WHERE ${col} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM rounds WHERE gallery_id = g.id AND kind = ? AND submitted_at = g.${col})`).all(kind)) {
        const id = insertRound((s) => db.prepare(s), x.id, kind, x.at, { id: null, name: '主客户' }, db.prepare(items).all(x.id));
        db.prepare('UPDATE rounds SET closed_at = ? WHERE gallery_id = ? AND kind = ? AND id <> ? AND closed_at IS NULL').run(x.at, x.id, kind, id);
      }
    }
    // 旧备注放进对话（算已读）
    db.exec(`
      INSERT INTO messages (gallery_id, photo_id, kind, role, name, body, created_at, read_at)
        SELECT f.gallery_id, f.photo_id, 'selection', 'owner', '主客户', f.note, g.submitted_at, datetime('now') FROM favorites f JOIN galleries g ON g.id = f.gallery_id
        WHERE f.note <> '' AND g.submitted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.photo_id = f.photo_id AND m.kind = 'selection');
      INSERT INTO messages (gallery_id, photo_id, kind, role, name, body, version, created_at, read_at)
        SELECT r.gallery_id, r.photo_id, 'tweak', 'owner', '主客户', r.note, r.version, r.created_at, datetime('now') FROM revisions r JOIN galleries g ON g.id = r.gallery_id
        WHERE r.note <> '' AND (r.done_at IS NOT NULL OR g.revision_submitted_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.photo_id = r.photo_id AND m.kind = 'tweak');
    `);
    // 已经有精修的旧相册：名单早就确认过了，不要全部跳出来当成新的待办
    if (first) db.exec("UPDATE galleries SET selection_locked_at = submitted_at WHERE submitted_at IS NOT NULL AND EXISTS (SELECT 1 FROM photos p WHERE p.gallery_id = galleries.id AND p.set_name = 'retouched')");
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return first;
}

function insertRound(q, gid, kind, at, actor, items) {
  const { n } = q('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM rounds WHERE gallery_id = ? AND kind = ?').get(gid, kind);
  const id = Number(q('INSERT INTO rounds (gallery_id, kind, number, submitted_at, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?)').run(gid, kind, n, at, actor.id, actor.name).lastInsertRowid);
  const ins = q('INSERT INTO round_items (round_id, photo_id, filename, version, note, status) VALUES (?, ?, ?, ?, ?, ?)');
  for (const i of items) ins.run(id, i.photo_id, i.filename, i.version, i.note || '', i.status || null);
  return id;
}

function create({ q }) {
  const one = (sql, ...a) => q(sql).get(...a);
  const ITEMS = {
    selection: 'SELECT f.photo_id, p.filename, p.version, f.note, NULL AS status FROM favorites f JOIN photos p ON p.id = f.photo_id WHERE f.gallery_id = ?',
    tweak: "SELECT r.photo_id, p.filename, r.version, r.note, r.status FROM revisions r JOIN photos p ON p.id = r.photo_id WHERE r.gallery_id = ? AND r.status IN ('open', 'working')",
  };
  function message(gid, photo_id, kind, role, name, body, version = null) {
    q("INSERT INTO messages (gallery_id, photo_id, kind, role, name, body, version, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'owner' THEN NULL ELSE datetime('now') END)")
      .run(gid, photo_id, kind, role, name, body, version, role);
  }
  // 客户提交：存快照，并把有变动的备注放进对话
  function submit(gid, kind, at, actor) {
    const items = q(ITEMS[kind]).all(gid);
    const id = insertRound(q, gid, kind, at, actor, items);
    for (const i of items) {
      if (!i.note) continue;
      // 解锁后原封不动再提交的备注，不重复放进对话；微调换了版本就算新的
      if (!one("SELECT 1 FROM messages WHERE photo_id = ? AND kind = ? AND role = 'owner' AND body = ? AND (kind = 'selection' OR version IS ?)", i.photo_id, kind, i.note, i.version)) message(gid, i.photo_id, kind, 'owner', actor.name, i.note, i.version);
    }
    return id;
  }
  // 结束一轮；微调顺便记下每张的处理结果
  const close = (gid, kind) => {
    if (kind === 'tweak') q(`UPDATE round_items SET status = COALESCE((SELECT status FROM revisions r WHERE r.photo_id = round_items.photo_id), status)
      WHERE round_id IN (SELECT id FROM rounds WHERE gallery_id = ? AND kind = 'tweak' AND closed_at IS NULL)`).run(gid);
    q("UPDATE rounds SET closed_at = datetime('now') WHERE gallery_id = ? AND kind = ? AND closed_at IS NULL").run(gid, kind);
  };
  // 归档目前的微调：连同每张的最后状态一起存
  function archiveTweaks(gid) {
    const items = q('SELECT r.photo_id, p.filename, r.version, r.note, r.status FROM revisions r JOIN photos p ON p.id = r.photo_id WHERE r.gallery_id = ?').all(gid);
    const cur = one("SELECT id FROM rounds WHERE gallery_id = ? AND kind = 'tweak' AND closed_at IS NULL ORDER BY id DESC", gid);
    const inCur = new Set(cur ? q('SELECT photo_id FROM round_items WHERE round_id = ?').all(cur.id).map((x) => x.photo_id) : []);
    const extra = items.filter((i) => !inCur.has(i.photo_id) && (i.status === 'open' || i.status === 'working'));
    if (extra.length) insertRound(q, gid, 'tweak', null, { id: null, name: '摄影师归档' }, extra);
    close(gid, 'tweak');
    q('DELETE FROM revisions WHERE gallery_id = ?').run(gid);
  }
  // 每一轮的内容，和上一轮相比加了 / 拿掉了 / 改了备注的
  function rounds(gid) {
    const list = q('SELECT id, kind, number, submitted_at, closed_at, actor_name FROM rounds WHERE gallery_id = ? ORDER BY kind, number').all(gid);
    const prev = {};
    for (const r of list) {
      r.items = q('SELECT photo_id, filename, version, note, status FROM round_items WHERE round_id = ? ORDER BY filename').all(r.id);
      const p = prev[r.kind];
      if (p && r.kind === 'selection') {
        const old = new Map(p.items.map((i) => [i.photo_id, i])), now = new Set(r.items.map((i) => i.photo_id));
        r.added = r.items.filter((i) => !old.has(i.photo_id)).map((i) => i.filename);
        r.removed = p.items.filter((i) => !now.has(i.photo_id)).map((i) => i.filename);
        r.renoted = r.items.filter((i) => old.has(i.photo_id) && old.get(i.photo_id).note !== i.note).map((i) => i.filename);
      }
      prev[r.kind] = r;
    }
    return list.reverse();
  }
  const covered = (gid) => one("SELECT COUNT(*) AS n FROM favorites f WHERE f.gallery_id = ? AND EXISTS (SELECT 1 FROM photos r WHERE r.source_photo_id = f.photo_id AND r.set_name = 'retouched')", gid).n;

  // 三种状态 + 首页要做的事
  function summary(g) {
    const gid = g.id, n = (sql) => one(sql, gid).n;
    const originals = n("SELECT COUNT(*) AS n FROM photos WHERE gallery_id = ? AND set_name = 'original' AND kind = 'photo'"), media = n('SELECT COUNT(*) AS n FROM photos WHERE gallery_id = ?');
    const retouched = n("SELECT COUNT(*) AS n FROM photos WHERE gallery_id = ? AND set_name = 'retouched'");
    const selected = n('SELECT COUNT(*) AS n FROM favorites WHERE gallery_id = ?'), done = covered(gid);
    const unlinked = originals ? n("SELECT COUNT(*) AS n FROM photos WHERE gallery_id = ? AND set_name = 'retouched' AND source_photo_id IS NULL AND source_state IS NOT 'none'") : 0;
    const tw = { open: 0, working: 0, updated: 0, confirmed: 0, declined: 0 };
    for (const x of q('SELECT status, COUNT(*) AS n FROM revisions WHERE gallery_id = ? GROUP BY status').all(gid)) tw[x.status] = x.n;
    const todo = tw.open + tw.working, wait = tw.updated + tw.declined;
    const unread = n("SELECT COUNT(*) AS n FROM messages WHERE gallery_id = ? AND role = 'owner' AND read_at IS NULL");

    const selection_state = !g.offer_retouch ? 'closed' : g.submitted_at ? (g.selection_locked_at ? 'locked' : 'submitted')
      : !g.allow_select || !originals ? 'closed' : n("SELECT COUNT(*) AS n FROM rounds WHERE gallery_id = ? AND kind = 'selection'") ? 'reopened' : 'open';
    const retouch_state = !g.offer_retouch ? 'none' : g.delivered_at ? 'delivered' : retouched ? 'partial' : g.selection_locked_at ? 'working' : 'none';
    const tweak_state = !g.offer_retouch || !retouched ? 'closed' : todo ? (!g.revision_submitted_at ? 'marking' : tw.working || wait ? 'working' : 'submitted')
      : wait ? 'confirm' : tw.confirmed ? 'done' : 'idle';

    const todos = [], add = (type, count, text) => todos.push({ type, count, text });
    if (g.change_requested_at) add('change', 1, '客户申请修改选片');
    else if (selection_state === 'submitted') add('submit', selected, `新提交 ${selected} 张，待确认`);
    if (g.offer_retouch && g.revision_submitted_at && todo) add('tweak', todo, `${todo} 张待微调`);
    if (unread) add('note', unread, `${unread} 条新备注`);
    if (g.offer_retouch && unlinked) add('unlinked', unlinked, `${unlinked} 张精修待关联原片`);
    if (tweak_state === 'marking') add('marking', todo, `客户标记了 ${todo} 张微调，还没提交`);
    if (retouch_state === 'delivered' && one(`SELECT ? >= COALESCE((SELECT MIN(created_at) FROM events), '')
      AND NOT EXISTS (SELECT 1 FROM events WHERE gallery_id = ? AND type = 'visit' AND created_at >= ?) AS n`, g.delivered_at, gid, g.delivered_at).n) add('unseen', 1, '已交付，客户还没回来看');
    const status = tweak_state === 'confirm' ? `${wait} 张已更新，等客户确认` : tweak_state === 'done' ? '微调已完成' : retouch_state === 'delivered' ? '已全部交付'
      : selection_state === 'locked' ? `精修中 ${done} / ${selected}` : selection_state === 'reopened' ? `重选中，已选 ${selected} 张`
      : selection_state === 'open' ? (selected ? `选片中 ${selected}${g.select_limit ? ' / ' + g.select_limit : ''}` : '等客户选片') : !media ? '还没上传照片' : '不需要选片';
    return { selection_state, retouch_state, tweak_state, selected, covered: done, unlinked, unread, tweaks: tw, todos, status,
      last_activity: one(`SELECT MAX(t) AS t FROM (SELECT MAX(created_at) AS t FROM events WHERE gallery_id = ? UNION ALL SELECT MAX(created_at) FROM audit WHERE gallery_id = ? AND actor_role <> 'admin')`, gid, gid).t,
      download: one("SELECT status, completed_at FROM download_jobs WHERE gallery_id = ? AND actor_role <> 'admin' ORDER BY created_at DESC, rowid DESC LIMIT 1", gid) || null };
  }
  const messages = (gid, time) => q(`SELECT id, photo_id, kind, role, name, body, version, ${time('created_at')} AS time, read_at FROM messages WHERE gallery_id = ? ORDER BY id`).all(gid);
  return { submit, close, archiveTweaks, rounds, covered, summary, message, messages };
}
module.exports = { migrate, create };
