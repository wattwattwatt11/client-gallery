// 用 v1.0.0 的真实代码建立数据，再用新版本打开；最后退回 v1.0.0 确认不会变成公开
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const { start, addPhoto, ROOT } = require('./helper');
test('旧数据升级：原链接、原密码、下载设置继续有效；退回旧版也不会公开', async (t) => {
  let old; try { old = execFileSync('git', ['show', 'v1.0.0:server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return t.skip('没有 v1.0.0 标签'); }
  const script = path.join(ROOT, `.v1-test-${process.pid}.js`); fs.writeFileSync(script, old);
  try {
    let s = await start({ script }); const dir = s.dir;
    const mk = async (o) => (await s.admin.post('/api/admin/galleries', { title: 'Old', ...o })).json.id;
    const locked = await mk({ password: '0520' }), open = await mk({});
    const p = await addPhoto(s, open, 'a.jpg'); await s.admin.patch('/api/admin/galleries/' + open, { allow_download: 0 });
    await s.client().put(`/api/g/${open}/favorites/${p}`, { note: '旧备注' });
    await s.stop();
    s = await start({ dir });
    const c = s.client();
    const r = (await c.get('/api/g/' + open)).json;
    assert.equal(r.favorites[0].note, '旧备注'); assert.equal(r.gallery.can.original, false); assert.equal(r.gallery.expires_at, null);
    assert.equal((await c.get('/api/g/' + locked)).status, 403);
    assert.equal((await c.post(`/api/g/${locked}/auth`, { password: '0520' })).status, 200);
    assert.equal((await c.get('/api/g/' + locked)).status, 200);
    await s.stop();
    s = await start({ dir }); await s.stop(); // 再启动一次，迁移不重复执行
    for (const f of ['gallery.db', 'gallery.db-wal']) if (fs.existsSync(path.join(dir, f))) assert.ok(!fs.readFileSync(path.join(dir, f)).includes('0520'), f + ' 里不能有明文密码');
    s = await start({ dir, script });
    assert.equal((await s.client().get('/api/g/' + locked)).status, 403, '退回旧版后仍然锁住');
    assert.equal((await s.client().get('/api/g/' + open)).json.favorites[0].note, '旧备注');
    await s.stop();
  } finally { fs.rmSync(script, { force: true }); }
});
