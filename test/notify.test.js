const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { start, addPhoto, gallery } = require('./helper');
// 最小的假邮件服务器；reject = true 时拒收
function mailbox() {
  const box = { got: [], reject: false };
  const srv = net.createServer((c) => {
    let data = false, buf = ''; c.write('220 test\r\n');
    c.on('error', () => {});
    c.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; box.got.push(box.cur); c.write('250 ok\r\n'); } else box.cur += line + '\n'; continue; }
        if (/^DATA/i.test(line)) { data = true; box.cur = ''; c.write('354 go\r\n'); }
        else if (/^RCPT/i.test(line) && box.reject) c.write('550 no\r\n');
        else if (/^QUIT/i.test(line)) c.end('221 bye\r\n');
        else c.write('250 ok\r\n');
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(Object.assign(box, { port: srv.address().port, close: () => srv.close() }))));
}
const until = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 30)); } throw new Error('等太久'); };

test('提交选片：站内一条、邮件一封；重复提交和刷新不会再通知；解锁后重新提交会再通知', async () => {
  const box = await mailbox(), s = await start({ env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(box.port), SMTP_INSECURE: '1', SMTP_FROM: 'g@example.com' } });
  try {
    assert.equal((await s.admin.put('/api/admin/settings', { notify_emails: 'not-an-email' })).status, 400);
    await s.admin.put('/api/admin/settings', { notify_emails: 'me@example.com' });
    const g = await gallery(s), t = await g.token(), c = s.client(), p = await addPhoto(s, g.id, 'a.jpg');
    await c.put(`/api/g/${t}/favorites/${p}`);
    await Promise.all([1, 2, 3].map(() => c.post(`/api/g/${t}/submit`))); await c.get('/api/g/' + t);
    await until(() => box.got.length);
    const list = async () => (await s.admin.get('/api/admin/notifications')).json;
    assert.equal((await list()).unread, 1); assert.equal(box.got.length, 1);
    await s.admin.patch('/api/admin/galleries/' + g.id, { submitted_at: null });
    await c.post(`/api/g/${t}/submit`); assert.equal((await list()).unread, 2);
    await s.admin.post('/api/admin/notifications/read', {}); assert.equal((await list()).unread, 0);
    // 邮件坏了也不影响客户提交，并且留在队列里等重试
    box.reject = true; await s.admin.patch('/api/admin/galleries/' + g.id, { submitted_at: null });
    assert.equal((await c.post(`/api/g/${t}/submit`)).status, 200);
    await until(async () => (await list()).list[0].email_error);
    assert.equal((await list()).list[0].email_status, 'pending');
  } finally { await s.stop(); box.close(); }
});
test('连续写备注合并成一条', async () => {
  const s = await start();
  try {
    const g = await gallery(s), t = await g.token(), c = s.client();
    for (const n of ['a', 'b', 'c']) { const p = await addPhoto(s, g.id, n + '.jpg'); await c.put(`/api/g/${t}/favorites/${p}`); await c.put(`/api/g/${t}/favorites/${p}`, { note: '修 ' + n }); }
    const { list } = (await s.admin.get('/api/admin/notifications')).json;
    assert.equal(list.length, 1); assert.match(list[0].body, /^3 张/);
  } finally { await s.stop(); }
});
