// 起一个独立的测试服务器：临时数据目录、随机端口，不碰真实数据
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const sharp = require('sharp');
const ROOT = path.join(__dirname, '..');
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function start({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-')), script = path.join(ROOT, 'server.js'), env = {} } = {}) {
  const port = await freePort();
  const p = spawn(process.execPath, [script], { env: { ...process.env, DATA_DIR: dir, PORT: port, ADMIN_PASSWORD: 'test-only', SMTP_HOST: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (d) => log += d); p.stderr.on('data', (d) => log += d);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { await fetch(base + '/api/admin/me'); break; } catch { if (i > 100) throw new Error('启动失败\n' + log); await new Promise((r) => setTimeout(r, 50)); } }
  // 每个 client 有自己的 cookie，等于一台独立的设备；ip 模拟 Cloudflare 传来的来源
  const client = (ip = '1.1.1.1') => {
    const jar = {};
    const call = async (method, url, body, headers = {}) => {
      const form = body instanceof FormData;
      const r = await fetch(base + url, { method, redirect: 'manual', headers: { 'user-agent': UA, 'cf-connecting-ip': ip, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body && !form ? { 'content-type': 'application/json' } : {}), ...headers }, body: form ? body : body ? JSON.stringify(body) : undefined });
      for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); jar[k] = v; }
      const buf = Buffer.from(await r.arrayBuffer());
      let json; try { json = JSON.parse(buf); } catch {}
      return { status: r.status, json, buf, headers: r.headers };
    };
    return { cookie: () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), get: (u, h) => call('GET', u, null, h), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b || {}), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u), call };
  };
  const admin = client('9.9.9.9');
  await admin.post('/api/admin/login', { password: 'test-only' });
  return { dir, base, client, admin, log: () => log, stop: () => new Promise((r) => { p.once('exit', r); p.kill(); }) };
}
let n = 0;
async function addPhoto(s, gid, name, set = 'original', query = '', who = s.admin) {
  const jpg = await sharp({ create: { width: 90, height: 60, channels: 3, background: { r: (n++ * 40) % 255, g: 120, b: 90 } } }).jpeg().toBuffer();
  const fd = new FormData(); fd.append('file', new Blob([jpg]), name);
  const r = await who.call('POST', `/api/admin/galleries/${gid}/photos?set=${set}${query}`, fd);
  if (r.status !== 200) throw new Error('上传失败 ' + r.buf);
  return r.json.id;
}
async function gallery(s, opts = {}) {
  const { json: { id } } = await s.admin.post('/api/admin/galleries', { title: 'Test', ...opts });
  const token = async () => (await s.admin.get('/api/admin/galleries/' + id)).json.actors.find((a) => a.role === 'owner').token;
  return { id, token };
}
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
module.exports = { mailbox, start, addPhoto, gallery, ROOT };
