// 注册、忘记密码等表单
(() => {
  const en = document.documentElement.lang === 'en', form = document.querySelector('[data-form]');
  const lang = document.querySelector('[data-keep]'); if (lang && location.hash) lang.href += location.hash; // 换语言时保留链接里的确认码
  if (!form) return;
  const kind = form.dataset.form, err = form.querySelector('.err'), btn = form.querySelector('[type=submit]'), done = document.querySelector('.done');
  const EN = {
    '太频繁了，请一小时后再试': 'Too many requests. Please try again in an hour', '目前没有开放注册': 'Sign-up is closed right now', '请填写工作室名称': 'Please enter your studio name', '邮箱格式不对': 'Please enter a valid email address',
    '密码至少 8 位': 'Your password needs at least 8 characters', '密码太长': 'This password is too long', '请先阅读并同意服务条款和隐私政策': 'Please accept the Terms and Privacy Policy', '确认邮件没寄出去，请稍后再试': 'We couldn’t send the confirmation email. Please try again later',
    '输错太多次，请 15 分钟后再试': 'Too many attempts. Please try again in 15 minutes', '这个链接已经用过或过期了，请重新申请': 'This link has expired or was already used. Please request a new one', '密码不对。忘了的话，可以用「忘记密码」重新设定': 'Wrong password. If you forgot it, use “Forgot password” to set a new one',
    '服务器还没有设置发信邮箱': 'Email isn’t available right now', '出错了，请再试一次': 'Something went wrong. Please try again', '已经重新寄出': 'Sent again',
  };
  const L = (s) => (en ? EN[s] || EN['出错了，请再试一次'] : s);
  async function post(url, body) {
    let r, d = {};
    try { r = await fetch('/api/account/' + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, lang: en ? 'en' : 'zh' }) }); d = await r.json(); } catch {}
    if (!r || !r.ok) throw new Error(L(d.error || '出错了，请再试一次'));
  }
  form.onsubmit = async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    const f = Object.fromEntries(new FormData(form));
    if ('terms' in f) f.terms = true;
    if (kind === 'verify' || kind === 'reset') f.token = location.hash.slice(1);
    try {
      await post(kind, f);
      if (kind === 'signup') document.cookie = `admin_lang=${en ? 'en' : 'zh'};path=/;max-age=31536000;samesite=lax`; // 后台也用同一种语言
      if (kind === 'verify') { location.replace('/admin'); return; }
      form.classList.add('hidden'); if (form.nextElementSibling?.classList.contains('alt')) form.nextElementSibling.classList.add('hidden');
      done.classList.remove('hidden'); const m = done.querySelector('[data-email]'); if (m) m.textContent = f.email;
      const again = done.querySelector('[data-resend]');
      if (again) again.onclick = async () => { again.disabled = true; try { await post('resend', { email: f.email }); again.textContent = L('已经重新寄出'); } catch (x) { again.textContent = x.message; } };
    } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  };
})();
