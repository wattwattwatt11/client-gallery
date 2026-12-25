// 品牌：Logo、主题、颜色、字体、联系方式。每个摄影师一份，相册可以各自挑主题和语言
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const CJK_SERIF = "'Songti SC', 'Noto Serif SC', 'STSong', Georgia, serif";
const CJK_SANS = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif";
const google = (family) => `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
// 只提供搭配过的组合，不开放任意字体。中文一律用设备自带的字体，不用下载好几 MB
const FONTS = {
  cormorant: { css: null, title: `'Cormorant Garamond', ${CJK_SERIF}` }, // 页面本来就有
  jost: { css: google('Jost:wght@300;400;500'), title: `'Jost', ${CJK_SANS}` },
  playfair: { css: google('Playfair+Display:wght@400;500'), title: `'Playfair Display', ${CJK_SERIF}` },
};
const THEMES = {
  classic: { font: 'cormorant', vars: {} }, // 原本的样子
  modern: { font: 'jost', vars: { '--bg': '#ffffff', '--surface': '#ffffff', '--ink': '#111111', '--muted': '#6b6b6b', '--line': '#e4e4e4' } },
  editorial: { font: 'playfair', vars: { '--bg': '#f4efe6', '--surface': '#fffdf9', '--ink': '#2a241c', '--muted': '#6f6557', '--line': '#ddd4c5' } },
};
const TEXT = { name: 60, signature: 80, phone: 40, copyright: 120, usage_zh: 1000, usage_en: 1000 };
const URLS = ['website', 'chat', 'instagram', 'facebook', 'xiaohongshu'];
const EMPTY = { name: '', signature: '', email: '', phone: '', website: '', chat: '', instagram: '', facebook: '', xiaohongshu: '', copyright: '', usage_zh: '', usage_en: '', theme: 'classic', font: 'auto', accent: '', bg: '', lang: 'zh', logo: '', logo_alpha: false };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

function migrate(db) {
  const g = db.prepare('PRAGMA table_info(galleries)').all().map((c) => c.name);
  for (const c of ['welcome', 'story']) if (!g.includes(c)) db.exec(`ALTER TABLE galleries ADD COLUMN ${c} TEXT DEFAULT ''`);
}

// 检查后台送来的资料；有问题就回传 { error }
function clean(body) {
  const out = {};
  for (const [k, max] of Object.entries(TEXT)) if (k in body) {
    out[k] = String(body[k] ?? '').trim();
    if (out[k].length > max) return { error: `文字太长（最多 ${max} 字）：${out[k].slice(0, 12)}…` };
  }
  if ('email' in body) {
    out.email = String(body.email ?? '').trim();
    if (out.email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(out.email)) return { error: '邮箱格式不对' };
  }
  for (const k of URLS) if (k in body) {
    let v = String(body[k] ?? '').trim();
    if (v && !/^[a-z][a-z0-9+.-]*:/i.test(v)) v = 'https://' + v;
    if (v) {
      let u; try { u = new URL(v); } catch {}
      if (!u || !['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.') || v.length > 300) return { error: `网址格式不对：${v.slice(0, 40)}` };
      v = u.href;
    }
    out[k] = v;
  }
  for (const k of ['accent', 'bg']) if (k in body) {
    out[k] = String(body[k] ?? '').trim().toLowerCase();
    if (out[k] && !/^#[0-9a-f]{6}$/.test(out[k])) return { error: '颜色格式不对，例如 #8a5a14' };
  }
  // 背景太深的话，深色的字会看不清楚
  if (out.bg && contrast(out.bg, '#6b6b6b') < 4) return { error: '背景颜色太深，字会看不清楚，请选浅一点的' };
  if ('theme' in body) { if (!Object.hasOwn(THEMES, body.theme)) return { error: '无效的主题' }; out.theme = body.theme; }
  if ('font' in body) { if (body.font !== 'auto' && !Object.hasOwn(FONTS, body.font)) return { error: '无效的字体' }; out.font = body.font; }
  if ('lang' in body) { if (!['zh', 'en'].includes(body.lang)) return { error: '无效的语言' }; out.lang = body.lang; }
  return { out };
}

// key = 设定的名字；dir = Logo 放哪里；url = Logo 网址的开头
function create({ setting, setSetting, dir, key = 'brand', url = '/brand/' }) {
  const get = () => { try { return { ...EMPTY, ...JSON.parse(setting(key, '{}')) }; } catch { return { ...EMPTY }; } };
  const save = (patch) => { const b = { ...get(), ...patch }; setSetting(key, JSON.stringify(b)); return b; };
  const file = (name) => path.join(dir, name);
  const drop = (name) => { if (/^logo-[0-9a-f]+\.png$/.test(name || '')) fs.rmSync(file(name), { force: true }); };

  async function setLogo(src) {
    // 去掉四周空白，统一转成 PNG
    let img = await sharp(src, { density: 300, limitInputPixels: 1e8 }).rotate().resize(1200, 480, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    try { img = await sharp(img).trim().png().toBuffer(); } catch {}
    const alpha = !(await sharp(img).stats()).isOpaque;
    const old = get().logo, name = `logo-${crypto.createHash('sha256').update(img).digest('hex').slice(0, 16)}.png`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file(name), img);
    const b = save({ logo: name, logo_alpha: alpha });
    if (old !== name) drop(old);
    return b;
  }
  const clearLogo = () => { const old = get().logo, b = save({ logo: '', logo_alpha: false }); drop(old); return b; };

  // 客户页面要用的外观：相册自己挑了主题就用它，否则跟随品牌
  function look(g) {
    const b = get(), own = g.theme && g.theme !== 'auto' && Object.hasOwn(THEMES, g.theme), theme = THEMES[own ? g.theme : b.theme];
    const font = FONTS[b.font !== 'auto' && !own ? b.font : theme.font], vars = { ...theme.vars, '--serif': font.title };
    if (b.bg && !own) Object.assign(vars, { '--bg': b.bg, '--muted': '#6b6b6b', '--line': `color-mix(in srgb, ${b.bg} 88%, #000)` });
    if (b.accent) Object.assign(vars, { '--fill': b.accent, '--fill-on': contrast(b.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#111111' });
    return { vars, font_css: font.css };
  }
  // 可以给客户看的品牌资料
  function view(g) {
    const b = get(), out = {};
    for (const k of ['name', 'signature', 'email', 'phone', ...URLS, 'copyright', 'logo_alpha']) out[k] = b[k];
    return { ...out, logo: b.logo ? url + b.logo : '', usage: (g.lang === 'en' ? b.usage_en || b.usage_zh : b.usage_zh || b.usage_en) };
  }
  return { url, get, save, setLogo, clearLogo, look, view, file };
}
module.exports = { migrate, clean, create, THEMES, FONTS, contrast };
