// 公开页面：首页、注册、忘记密码、条款、隐私。服务器直接产生 HTML，搜索引擎和关掉脚本的人都看得到
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PUB = path.join(__dirname, '..', 'public');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const v = (name) => `/${name}?v=${crypto.createHash('md5').update(fs.readFileSync(path.join(PUB, name))).digest('hex').slice(0, 8)}`;
const CSS = v('style.css'), SITE_CSS = v('site.css'), SITE_JS = v('site.js');

const home = require('./home')({ esc, v });

const field = (label, name, type, more = '') => `<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" required ${more}></div>`;
const box = (title, body) => `<section class="box"><h1>${title}</h1>${body}</section>`;
const formOf = (id, fields, button, after = '') => `<form data-form="${id}">${fields}<p class="err" role="alert"></p><button class="btn solid" type="submit">${button}</button></form>${after}`;
const PAGES = {
  home: { title: ({ t }) => t('给摄影师的客户相册', 'Client galleries for photographers'), body: home },
  signup: { title: ({ t }) => t('注册', 'Create account'), body: ({ t, open }) => (open ? box(t('创建你的账号', 'Create your account'), formOf('signup',
    field(t('工作室或摄影师名称', 'Studio or photographer name'), 'name', 'text', 'maxlength="60" autocomplete="organization"') + field(t('邮箱', 'Email'), 'email', 'email', 'autocomplete="email"') + field(t('密码（至少 8 位）', 'Password (at least 8 characters)'), 'password', 'password', 'minlength="8" maxlength="200" autocomplete="new-password"')
    + `<label class="agree"><input type="checkbox" name="terms" required> <span>${t('我同意<a href="/terms" target="_blank">服务条款</a>和<a href="/privacy" target="_blank">隐私政策</a>', 'I agree to the <a href="/terms" target="_blank">Terms</a> and <a href="/privacy" target="_blank">Privacy Policy</a>')}</span></label>`,
    t('注册', 'Create account'), `<p class="alt">${t('已经有账号？', 'Already have an account?')} <a href="/admin">${t('登录', 'Sign in')}</a></p>`)
    + `<div class="done hidden"><p>${t('确认邮件已经寄到 <b data-email></b>。点里面的链接就能完成注册，链接 2 天内有效。', 'We’ve sent a confirmation email to <b data-email></b>. Open the link inside to finish. It works for 2 days.')}</p><p class="alt">${t('没收到？先看看垃圾邮件，或', 'Nothing there? Check your spam folder, or')} <button type="button" class="link" data-resend>${t('重新寄一次', 'send it again')}</button></p></div>`)
    : box(t('目前没有开放注册', 'Sign-up is closed right now'), `<p>${t('这一批名额已满或还没开始。已经有账号的可以直接登录。', 'This round is full or hasn’t started yet. If you already have an account, you can sign in.')}</p><p><a class="btn solid" href="/admin">${t('登录', 'Sign in')}</a></p>`)) },
  verify: { title: ({ t }) => t('完成注册', 'Finish signing up'), body: ({ t }) => box(t('完成注册', 'Finish signing up'), `<p>${t('输入注册时设的密码，账号就开通了。', 'Enter the password you chose to activate your account.')}</p>` + formOf('verify', field(t('密码', 'Password'), 'password', 'password', 'autocomplete="current-password"'), t('开通账号', 'Activate account'), `<p class="alt"><a href="/forgot">${t('忘记密码', 'Forgot password')}</a></p>`)) },
  forgot: { title: ({ t }) => t('忘记密码', 'Forgot password'), body: ({ t }) => box(t('重新设定密码', 'Reset your password'), formOf('forgot', field(t('注册用的邮箱', 'Your account email'), 'email', 'email', 'autocomplete="email"'), t('寄重设链接', 'Send reset link'), `<p class="alt"><a href="/admin">${t('回到登录', 'Back to sign in')}</a></p>`)
    + `<div class="done hidden"><p>${t('如果 <b data-email></b> 注册过，几分钟内会收到重设密码的邮件。链接 1 小时内有效。', 'If <b data-email></b> has an account, a reset email will arrive within a few minutes. The link works for 1 hour.')}</p></div>`) },
  reset: { title: ({ t }) => t('设定新密码', 'Choose a new password'), body: ({ t }) => box(t('设定新密码', 'Choose a new password'), formOf('reset', field(t('新密码（至少 8 位）', 'New password (at least 8 characters)'), 'password', 'password', 'minlength="8" maxlength="200" autocomplete="new-password"'), t('保存新密码', 'Save new password'))
    + `<div class="done hidden"><p>${t('密码已经更新，其他设备都登出了。', 'Your password is updated and other devices are signed out.')}</p><p><a class="btn solid" href="/admin">${t('登录', 'Sign in')}</a></p></div>`) },
  terms: { title: ({ t }) => t('服务条款', 'Terms of Service'), body: (c) => legal(c, 'terms') },
  privacy: { title: ({ t }) => t('隐私政策', 'Privacy Policy'), body: (c) => legal(c, 'privacy') },
};

function legal({ t, site_name, site_email, quota_gb }, kind) {
  const S = esc(site_name), mail = site_email ? `<a href="mailto:${esc(site_email)}">${esc(site_email)}</a>` : t('（联系邮箱待填）', '(contact email to be added)');
  const terms = [
    [t('这项服务', 'The service'), t(`${S} 让摄影师建立客户相册、收集选片和交付照片。目前是测试阶段，功能可能调整，也可能短暂中断。`, `${S} lets photographers create client galleries, collect selections and deliver photos. It is in beta, so features may change and short interruptions can happen.`)],
    [t('你的账号', 'Your account'), t('请使用真实的邮箱，并保管好密码。你要对账号里的操作负责。你需要年满 18 岁。', 'Use a real email address and keep your password safe. You are responsible for activity on your account. You must be at least 18.')],
    [t('照片的版权', 'Your photos'), t('照片的权利仍然属于你或原本的权利人。你只授权我们为了提供服务而储存、产生预览图，并展示给你分享的对象。我们不会拿你的照片做宣传或训练 AI。', 'You or the original owner keep all rights. You allow us only to store your photos, create previews and show them to the people you share with. We don’t use your photos for marketing or AI training.')],
    [t('你要保证的事', 'What you must ensure'), t('你有权上传这些照片，并已取得必要的同意，特别是照片里有未成年人时。不可以上传违法、侵权、涉及剥削或含恶意程式的内容，也不可以用来乱发信息或攻击别人。', 'You have the right to upload the photos and any consent needed, especially where minors appear. Do not upload content that is illegal, infringing, exploitative or malicious, or use the service for spam or attacks.')],
    [t('备份', 'Backups'), t('请保留自己的原始文件。这项服务用来展示和交付，不能当作唯一的备份。', 'Keep your own original files. The service is for presenting and delivering photos, not your only backup.')],
    [t('空间和费用', 'Space and fees'), t(`测试期间免费，每个账号默认 ${quota_gb} GB。以后如果收费，会先通知你，由你决定要不要继续。`, `Free during beta, with ${quota_gb} GB per account by default. If we introduce fees, we’ll tell you first and you decide whether to continue.`)],
    [t('停用和注销', 'Suspension and closing'), t('违反条款的账号可能被停用。你可以随时注销，30 天后资料会永久删除。如果我们要结束服务，会至少提前 30 天通知，让你有时间下载。', 'Accounts that break these terms may be suspended. You can close yours at any time, and its data is permanently deleted after 30 days. If we end the service, we’ll give at least 30 days’ notice so you can download your files.')],
    [t('责任', 'Liability'), t('服务按现状提供。在法律允许的范围内，我们不对间接损失负责。你依法享有的权利不受影响。', 'The service is provided as is. To the extent the law allows, we are not liable for indirect losses. Your legal rights are not affected.')],
    [t('联系和举报', 'Contact and reports'), t(`有问题，或发现侵权、不当的内容，请写信到 ${mail}。`, `For questions, or to report infringing or inappropriate content, write to ${mail}.`)],
  ];
  const privacy = [
    [t('我们保存什么', 'What we store'), t('摄影师：名称、邮箱、加密后的密码、品牌资料、上传的照片和相册设定（相册密码加密保存，摄影师自己可以查看）。客户：选片、备注、推荐，以及打开和下载的记录。', 'Photographers: name, email, hashed password, branding, uploaded photos and gallery settings (gallery passwords are encrypted, and the photographer can look them up). Clients: selections, notes, suggestions, and records of visits and downloads.')],
    [t('访问统计', 'Visit statistics'), t('我们用随机编号区分访客，不保存 IP 地址。为了挡住猜密码的人，会保存来源的加密代号，30 天后删除。', 'Visitors are told apart by a random ID and we don’t store IP addresses. To stop password guessing we keep a hashed code of the source for 30 days.')],
    [t('Cookie', 'Cookies'), t('只用来保持登录、记住相册密码已通过、语言选择和访问统计。没有广告追踪。', 'Used only to keep you signed in, remember an unlocked gallery, your language and visit statistics. No advertising trackers.')],
    [t('谁看得到', 'Who can see it'), t('相册只给拿到链接的人看。别的摄影师看不到你的资料。平台管理员只看得到账号名称、邮箱、用量和登录时间，不会在后台浏览你的相册；维护服务器或处理举报时，可能需要接触到文件。', 'Galleries are visible to people with the link. Other photographers can’t see your data. The administrator sees account names, emails, usage and sign-in times, not your galleries. Files may be accessed when maintaining the server or handling a report.')],
    [t('存放地点和合作服务', 'Location and providers'), t('照片存放在新加坡的 Oracle Cloud 服务器，连线经过 Cloudflare，邮件由邮件服务商寄送，字体从 Google Fonts 载入。我们不出售资料。', 'Photos are stored on an Oracle Cloud server in Singapore. Traffic passes through Cloudflare, email is sent by an email provider and fonts load from Google Fonts. We don’t sell data.')],
    [t('保留多久', 'How long we keep it'), t('删除的相册在回收站保留 30 天。注销的账号 30 天后永久删除。服务器备份可能会再多保留一段时间。', 'Deleted galleries stay in the trash for 30 days. Closed accounts are permanently deleted after 30 days. Server backups may remain a little longer.')],
    [t('你的权利', 'Your rights'), t(`你可以要求查看、更正或删除自己的资料，请写信到 ${mail}。如果你是客户，照片的问题请先联系你的摄影师。`, `You can ask to see, correct or delete your data by writing to ${mail}. If you are a client, please contact your photographer first about your photos.`)],
  ];
  return `<section class="legal"><h1>${kind === 'terms' ? t('服务条款', 'Terms of Service') : t('隐私政策', 'Privacy Policy')}</h1>${(kind === 'terms' ? terms : privacy).map(([a, b]) => `<h2>${a}</h2><p>${b}</p>`).join('')}</section>`;
}

function render(name, ctx) {
  const en = ctx.lang === 'en', t = (zh, e) => (en ? e : zh), c = { ...ctx, t }, S = esc(ctx.site_name), page = PAGES[name];
  const root = ctx.open ? '/' : '/home';
  return `<!doctype html>
<html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${name === 'home' ? `${S} · ${page.title(c)}` : `${page.title(c)} · ${S}`}</title>
<meta name="description" content="${t('给摄影师的客户相册：展示、选片、精修微调和交付。', 'Client galleries for photographers: present, select, refine and deliver.')}">
${['verify', 'reset'].includes(name) || !ctx.open ? '<meta name="robots" content="noindex">' : ''}
${name === 'home' ? `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@300;400&family=Jost:wght@300;400&family=Playfair+Display:wght@400&text=${encodeURIComponent('Alya & Daniel Your Studio')}&display=swap" rel="stylesheet">` : ''}
<link rel="stylesheet" href="${CSS}"><link rel="stylesheet" href="${SITE_CSS}"></head>
<body class="site p-${name}">
<header class="nav"><div class="wrap"><a class="logo" href="${root}">${S}</a><nav>${name === 'home' ? `<a class="wide" href="#features">${t('功能', 'Features')}</a><a class="wide" href="#price">${t('价格', 'Pricing')}</a>` : ''}<a href="?lang=${en ? 'zh' : 'en'}" hreflang="${en ? 'zh' : 'en'}" data-keep>${en ? '中文' : 'English'}</a><a href="/admin">${t('登录', 'Sign in')}</a>${ctx.open && name !== 'signup' ? `<a class="btn solid" href="/signup">${t('注册', 'Sign up')}</a>` : ''}</nav></div></header>
<main>${page.body(c)}</main>
<footer class="foot"><div class="wrap"><span>${S}</span><nav><a href="/terms">${t('服务条款', 'Terms')}</a><a href="/privacy">${t('隐私政策', 'Privacy')}</a>${ctx.site_email ? `<a href="mailto:${esc(ctx.site_email)}">${t('联系我们', 'Contact')}</a>` : ''}<a href="https://github.com/wattwattwatt11/client-gallery" rel="noopener">${t('源代码', 'Source code')}</a></nav></div></footer>
<script src="${SITE_JS}"></script></body></html>`;
}

const mails = {
  zh: {
    verify: ({ name, site, link }) => [`确认你的邮箱 · ${site}`, `${name}，你好：\n\n点下面的链接，输入注册时设的密码，就能开通账号（2 天内有效）：\n${link}\n\n如果不是你注册的，忽略这封邮件就好。`],
    exists: ({ site, link }) => [`你已经有账号了 · ${site}`, `有人用这个邮箱注册，但你已经有账号了，直接登录就可以。\n\n忘记密码的话，可以在这里重新设定：\n${link}\n\n如果不是你操作的，忽略这封邮件就好。`],
    reset: ({ name, site, link }) => [`重新设定密码 · ${site}`, `${name}，你好：\n\n点下面的链接设定新密码（1 小时内有效）：\n${link}\n\n如果不是你要求的，忽略这封邮件就好，密码不会改变。`],
  },
  en: {
    verify: ({ name, site, link }) => [`Confirm your email · ${site}`, `Hi ${name},\n\nOpen this link and enter the password you chose to activate your account. It works for 2 days:\n${link}\n\nIf this wasn’t you, you can ignore this email.`],
    exists: ({ site, link }) => [`You already have an account · ${site}`, `Someone tried to sign up with this email, but you already have an account. You can simply sign in.\n\nForgot your password? Reset it here:\n${link}\n\nIf this wasn’t you, you can ignore this email.`],
    reset: ({ name, site, link }) => [`Reset your password · ${site}`, `Hi ${name},\n\nOpen this link to choose a new password. It works for 1 hour:\n${link}\n\nIf this wasn’t you, ignore this email. Your password won’t change.`],
  },
};
module.exports = { render, mails, PAGES };
