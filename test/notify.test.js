const { test } = require('node:test');
const assert = require('node:assert/strict');
const { start, addPhoto, gallery, mailbox } = require('./helper');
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
