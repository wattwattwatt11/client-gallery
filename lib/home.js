// 首页。手机和平板里的画面是照着真正的客户页面用 HTML 画的，不是截图：
// 中英文都清楚，站长指定了示范相册就自动换成里面的照片
// 内建照片：名称 → 宽高比。全部 CC0，出处在 public/samples/CREDITS.txt
const SHOTS = {
  cover: .672, wide: 1.5, veil: 1.5, gown: .667, clouds: 1.5, sand: .667, rings: 1.5, tulips: 1.5, blush: 1.5, bouquet: 1.5, beach: 1.5, garden: 1.5, steps: 1.5, window: .667, hands: 1.5, ribbon: 1.5, embrace: 1.5, sky: 1.5, shore: 1.5,
};
const NAMES = Object.keys(SHOTS);

// 前半是客户页面本来的图标，后半是「细节」用的
const ICONS = {
  heart: '<path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.6 3.4 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/>',
  down: '<path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/>',
  tune: '<path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.6"/><circle cx="8" cy="16" r="2.6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  lock: '<path d="M7.5 10.5V8a4.5 4.5 0 0 1 9 0v2.5M5.5 10.5h13v9.5h-13zM12 14v2.5"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5z"/>',
  film: '<path d="M3.5 6h17v12h-17zM10.3 9.4v5.2l4.4-2.6z"/>',
  people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19c.3-3.4 2.6-5.4 6-5.4s5.7 2 6 5.4M15.8 5.6a3.2 3.2 0 0 1 0 5.8M17.6 14.1c2 .7 3.2 2.4 3.4 4.9"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2V12l3.2 2"/>',
  chart: '<path d="M4 20h16M7 16.5V12M12 16.5v-10M17 16.5V9"/>',
  layers: '<path d="M12 4l8.5 4.5L12 13 3.5 8.5zM4.2 12.3L12 16.5l7.8-4.2M4.2 16L12 20.2l7.8-4.2"/>',
  box: '<path d="M4 8.2L12 4l8 4.2v7.6L12 20l-8-4.2zM4 8.2l8 4.2 8-4.2M12 12.4V20"/>',
};
const icon = (n, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#h-${n}"/></svg>`;
const sprite = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICONS).map(([k, d]) => `<symbol id="h-${k}" viewBox="0 0 24 24">${d}</symbol>`).join('')}</svg>`;
const signal = '<svg viewBox="0 0 76 13" aria-hidden="true"><path d="M0 9.5a1 1 0 0 1 1-1h1.3a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1zM5 7.2a1 1 0 0 1 1-1h1.3a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM10 4.3a1 1 0 0 1 1-1h1.3a1 1 0 0 1 1 1v7.4a1 1 0 0 1-1 1H11a1 1 0 0 1-1-1zM15 1.3a1 1 0 0 1 1-1h1.3a1 1 0 0 1 1 1v10.4a1 1 0 0 1-1 1H16a1 1 0 0 1-1-1z"/><path d="M25.3 4.7a10.2 10.2 0 0 1 14 0M28 7.8a6.3 6.3 0 0 1 8.6 0" fill="none" stroke="currentColor" stroke-width="2.1"/><path d="M32.3 12.6l-2.4-2.5a3.5 3.5 0 0 1 4.8 0z"/><rect x="48.5" y=".5" width="23" height="11.7" rx="3.6" fill="none" stroke="currentColor" opacity=".4"/><rect x="50" y="2" width="20" height="8.7" rx="2.3"/><path d="M73 4.3v4a2.2 2.2 0 0 0 0-4z" opacity=".45"/></svg>';

// 中文只在标点后换行，不拆开词（site.css 的 keep-all）。Safari 不会自己在标点后换行，所以每个标点后面都标出来
const phrase = (t) => (zh, en) => { const s = t(zh, en); return s === zh ? s.replace(/[，。、；！？]+(?=.)/g, '$&<wbr>') : s; };
// 中文大标题的标点自带半格空白：逗号收紧一点，结尾的句号不算宽度，置中才是真的置中
const tidy = (s) => s.replace(/，/g, '<i class="c">，</i>').replace(/。$/, '<i class="e">。</i>');

module.exports = ({ esc, v }) => {
  const FILES = Object.fromEntries(NAMES.map((n) => [n, v(`samples/${n}.webp`)]));

  return function home({ t: plain, photos, demo, quota_gb, seats }) {
    const t = phrase(plain);
    const own = (n) => photos.length && photos[Math.max(0, NAMES.indexOf(n) - 1) % photos.length]; // cover 和 wide 都是封面
    const ratio = (n) => { const p = own(n); return (p ? p.w / p.h || 1.5 : SHOTS[n]).toFixed(3); };
    const img = (n, size = 'thumb', more = ' loading="lazy"') => { const p = own(n); return `<img src="${p ? `${p.src}${size}?v=${p.v}` : FILES[n]}" alt="" decoding="async"${more}>`; };

    const names = 'Alya &amp; Daniel', studio = t('你的工作室', 'Your Studio'), date = t('2026 年 12 月 20 日', '20 December 2026');
    const tile = (n, on) => `<div class="tl" style="--r:${ratio(n)}">${img(n)}<span class="hb ${['', 'on', 'tap'][on]}">${icon('heart')}</span></div>`;
    const tabs = `<span class="tabs"><span>${t('精修', 'Retouched')}</span><span class="on">${t('全部照片', 'All photos')}</span></span>`;
    const brief = `<p class="hint">${t('点 ♡ 选出要精修的照片，最多 20 张。', 'Tap ♡ on up to 20 photos to retouch.')}</p>`;
    const hint = brief.replace('</p>', t('<wbr>点开可以写备注。</p>', ' Open one to add a note.</p>'));
    const six = '<b class="n">6<i>7</i></b>'; // 滑到选片那张卡时，会自己点一颗心，6 变 7
    const tools = `<span class="tools">${icon('tune')}${icon('heart', 'on')}${six}${icon('down')}</span>`;

    // ---------- 设备 ----------
    const mine = photos.length ? ' own' : '';
    const phone = (cls, body) => `<div class="ph ${cls}${mine}"><div class="sc"><div class="st"><b>9:41</b>${signal}</div>${body}</div></div>`;
    const cover = (kind, more, n = 'cover') => `<div class="cv ${kind}">${img(n, 'web', more)}<span class="mk">${studio}</span><div class="ti"><b>${names}</b><span>${date}</span><em>${t('查看相册', 'View gallery')}</em></div></div>`;
    // 内建照片的顺序是挑过的；示范相册横直、张数都不一定，就一直排到屏幕放满为止
    const wall = mine ? [] : ['veil', 'gown', 'clouds', 'sand', 'rings', 'tulips', 'blush', 'steps', 'bouquet', 'ribbon'];
    const cols = mine ? [[], []] : [['clouds', 'gown', 'rings', 'embrace', 'beach'], ['veil', 'bouquet', 'sand', 'hands', 'blush']];
    const nth = (i) => NAMES[2 + i % (NAMES.length - 2)]; // 封面以外的，轮着用
    if (mine) for (let i = 0, w = 0, h = [0, 0]; i < 60 && (w < 16 || Math.min(...h) < 4); i++) {
      const n = nth(i), r = +ratio(n), k = h[1] < h[0] ? 1 : 0;
      if (w < 16) { wall.push(n); w += r; }
      if (h[k] < 4) { cols[k].push(n); h[k] += 1 / r; }
    }
    const hearts = [1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0], taps = [[1, 1, 0, 0, 0], [1, 2, 1, 0, 0]];
    const rows = (list, k = 0) => `<div class="rows">${list.map((n, i) => tile(n, hearts[(i + k) % hearts.length])).join('')}</div>`;
    const pair = `<div class="cols">${cols.map((c, k) => `<div>${c.map((n, i) => tile(n, taps[k][i] || 0)).join('')}</div>`).join('')}</div>`;
    const pad = `<div class="pad"><div class="sc"><div class="st"><b>9:41&ensp;${t('12月20日 周日', 'Sun 20 Dec')}</b>${signal}</div>
      <div class="gb"><b>${names}</b>${tabs}${tools}</div>${hint}${rows(wall)}</div></div>`;
    const grid = `<div class="gb"><b>${names}</b>${tools}</div>${brief}${pair}
      <div class="bar"><span>${t(`已选 ${six} / 20 张`, `Selected ${six} / 20`)}</span><em>${t('提交选片', 'Submit selection')}</em></div>`;
    // 客户打开的一整页：封面、导航、照片墙。三种封面都在，选了哪个主题就显示哪个；往下滑到这里时设备停住，public/site.js 让里面的相册接着滑
    const album = (n, tip, body) => `<div class="album">${['full', 'half', 'frame'].map((k) => cover(k, ' loading="lazy"', n)).join('')}<div class="gb"><b>${names}</b>${tabs}${tools}</div>${tip}${body}<p class="by">${studio}</p></div>`;
    const lines = []; // 笔记本里的照片墙：三行，每行都排满
    for (let i = 0, row = [], w = 0; lines.length < 3 && i < 60; i++) {
      const n = mine ? nth(i + 8) : ['clouds', 'gown', 'veil', 'rings', 'sand', 'tulips', 'bouquet', 'window', 'garden'][i];
      row.push(n); w += +ratio(n);
      if (w > 3.4) { lines.push(row); row = []; w = 0; }
    }
    const mac = `<div class="mac"><div class="lid"><div class="sc">${album('wide', hint, lines.map((l, i) => rows(l, i * 3)).join(''))}</div></div><div class="base"></div></div>`;
    const marks = (on) => `<div class="marks">${[t('♡ 确定', '♡ Yes'), t('备选', 'Maybe'), t('排除', 'No')].map((x, i) => `<span${i === on ? ' class="on"' : ''}>${x}</span>`).join('')}</div>`;
    const compare = `<div class="ct"><span>←</span><span>${t('看 4 张', 'Show 4')}</span><i>1–2 / 20</i><span>→</span><span>${t('关闭', 'Close')}</span></div>
      <div class="pair"><div>${img('tulips')}${marks(0)}</div><div>${img('garden')}${marks(1)}</div></div>`;

    // ---------- 卡片里的画面 ----------
    const found = ['clouds', 'veil', 'gown', 'bouquet', 'sand', 'rings'];
    const lightroom = `<div class="lr"><div class="lf"><span>${t('图库筛选器：', 'Library Filter:')}</span><b>${t('文本', 'Text')}</b><span>${t('属性', 'Attribute')}</span><span>${t('元数据', 'Metadata')}</span><span>${t('无', 'None')}</span></div>
      <div class="lq"><span>${t('文件名', 'Filename')}</span><span>${t('包含', 'Contains')}</span><em>DSC_0211, DSC_0218, DSC_0225, DSC_0246, DSC_0253, DSC_0260</em></div>
      <div class="lg">${found.map((n, i) => `<div><span>${i + 1}</span><div>${img(n)}</div></div>`).join('')}</div></div><p class="pop">${t('已复制 6 个文件名', '6 filenames copied')}</p>`;
    const talk = `<div class="photo">${img('sky', 'web')}</div><div class="chat"><div class="q"><b>Alya</b>${t('这张可以再亮一点吗？', 'Could this be a little brighter?')}</div><div class="a"><b>${studio}</b>${t('调好了，你看看。', 'Done. Have a look.')}</div><div class="ok"><em>${t('满意 ✓', 'Looks good ✓')}</em><span>${t('还想再调', 'More changes')}</span></div></div>`;
    const sheet = `<div class="sheet"><div><b>${t('下载照片', 'Download photos')}</b>${icon('x')}</div><em>${t('下载全部照片', 'Download all photos')}</em><p>${t('精修成片 + 调色原片<br>428 张 · 约 6.2 GB', 'Retouched + originals<br>428 photos · about 6.2 GB')}</p><dl><dt>${t('我选的照片', 'My selected photos')}</dt><dd>${t('20 张 · 约 310 MB', '20 photos · 310 MB')}</dd></dl></div>`;

    const card = (cls, title, text, show) => `<article class="card ${cls} rise"><div class="say"><h3>${tidy(title)}</h3><p>${text}</p></div><div class="show" aria-hidden="true">${show}</div></article>`;
    const looks = [
      ['classic', t('经典', 'Classic'), t('满版封面，优雅的衬线字体。', 'A full-screen cover and elegant serif type.')],
      ['modern', t('现代', 'Modern'), t('纯白背景，利落的字体。', 'Pure white with clean type.')],
      ['editorial', t('杂志', 'Editorial'), t('留白的画框，温暖的米色。', 'A framed cover on warm paper.')],
    ];
    const details = [
      ['lock', t('密码和期限', 'Passwords and expiry'), t('可以加密码，也能设定有效期。', 'Add a password to any gallery and set when its link expires.')],
      ['globe', t('中文和英文', 'English and Chinese'), t('每个相册各选一种，整页跟着换。', 'Pick a language per gallery and the whole page follows.')],
      ['film', t('影片和动图', 'Video and GIF'), t('婚礼影片、GIF 和照片放在一起。', 'Keep wedding films and GIFs in the same gallery as the photos.')],
      ['people', t('亲友推荐', 'Family suggestions'), t('亲友能帮忙挑，最后由新人决定。', 'Family can suggest favourites. The couple has the final say.')],
      ['clock', t('自动排好', 'Sorted for you'), t('拖进整个文件夹，按拍摄时间排。', 'Drop in a whole folder and it’s ordered by time taken.')],
      ['layers', t('保留每一版', 'Every version kept'), t('换上新版，之前的版本也还在。', 'Upload a new version and the earlier ones are still there.')],
      ['box', t('大相册分开打包', 'Big galleries, split'), t('自动分成几个文件，逐个下载。', 'Large downloads are split into parts automatically.')],
      ['chart', t('访问统计', 'Visit statistics'), t('打开和下载几次，后台看得到。', 'See how often a gallery was opened and downloaded.')],
    ];
    const faq = [
      [t('客户需要注册或下载 App 吗？', 'Do my clients need an account or an app?'), t('不用。客户打开你给的链接就能看照片、选片和下载，你也可以加上密码。', 'No. They open your link to view, select and download. You can add a password if you like.')],
      [t('照片会被压缩吗？', 'Are my photos compressed?'), t('不会。网页上看的是另外产生的预览图，客户下载的是你上传的原文件。', 'No. The page shows separate previews. Clients download the exact files you uploaded.')],
      [t('可以配合 Lightroom 吗？', 'Does it work with Lightroom?'), t('可以。一键复制客户选好的文件名，贴到 Lightroom 的筛选器，就能找出全部已选照片。', 'Yes. Copy the selected filenames in one click and paste them into the Lightroom filter to find every chosen photo.')],
      [t('别的摄影师看得到我的客户吗？', 'Can other photographers see my clients?'), t('看不到。每个账号的相册、品牌和数据都是分开的。', 'No. Galleries, branding and statistics are kept separate for every account.')],
      [t('不想用了怎么办？', 'What if I want to leave?'), t('你随时可以下载照片，也可以自己注销账号。注销 30 天后，照片和资料会全部删除。', 'You can download your photos and close your account at any time. Everything is deleted 30 days after closing.')],
    ];
    const cta = `<a class="btn solid" href="/signup">${t('免费注册', 'Sign up free')}</a>`;
    const more = demo && photos.length ? `<a class="more" href="/g/${esc(demo)}" target="_blank" rel="noopener">${t('打开示范相册', 'Open a sample gallery')}</a>` : `<a class="more" href="#features">${t('看看怎么用', 'See how it works')}</a>`;

    return `${sprite}
<section class="hero"><div class="wrap">
  <h1>${tidy(t('好照片，好好交付。', 'Beautiful photos. Beautifully delivered.'))}</h1>
  <p class="lead">${t('给摄影师的客户相册。<br class="brk">选片、精修、下载，一个链接就够。', 'Client galleries for photographers. Select, refine and download, all from one link.')}</p>
  <div class="cta">${cta}${more}</div>
  <p class="note">${t('测试期间免费。客户不用注册，也不用下载&nbsp;App。', 'Free during beta. Clients need no account and no app.')}</p>
</div><div class="stage" aria-hidden="true">${pad}${phone('side', grid)}${phone('front', cover('full', ' fetchpriority="high"'))}${phone('side', compare)}</div></section>

<section class="flow" id="features"><div class="wrap">
  <h2 class="rise">${tidy(t('从选片到交付，一气呵成。', 'From first pick to final download.'))}</h2>
  <div class="cards">
    ${card('wide pick', t('选片，点一下就好。', 'Choosing takes one tap.'), t('客户打开链接，点&nbsp;♡&nbsp;选照片、写备注，也能并排比较。选满张数会提醒。', 'Clients open the link, tap ♡, leave notes and compare photos side by side. They’re told when they reach the limit.'), phone('one', grid) + phone('two', compare))}
    ${card('back', t('一键回到 Lightroom。', 'Straight back to Lightroom.'), t('复制客户选好的文件名，贴进图库筛选器，要修的照片就全部找出来了。', 'Copy the chosen filenames, paste them into the Library Filter, and every photo to retouch is right there.'), lightroom)}
    ${card('talk', t('意见，跟着照片走。', 'Feedback stays with the photo.'), t('哪张要改、怎么改、改到第几版，都记在那张照片上，不用翻聊天记录。', 'What to change, what you replied and which version it’s on. No more digging through chats.'), talk)}
    ${card('wide take' + mine, t('原图打包，一次带走。', 'Originals, ready to take home.'), t('客户下载的就是你上传的原文件。iPhone&nbsp;可以直接存进相簿，电脑可以下载&nbsp;ZIP。', 'Clients get the exact files you uploaded, saved to Photos on iPhone or as a ZIP on a computer.'), img('shore', 'web') + sheet)}
  </div></div></section>

<section class="looks"><div class="wrap">
  <h2 class="rise">${tidy(t('看起来像你的作品，不像网盘。', 'Looks like your work. Not a file share.'))}</h2>
  <p class="lead rise">${t('放上你的&nbsp;Logo&nbsp;和颜色，主题和封面自由搭配。客户看到的，是你的名字。', 'Add your logo and colour, then mix and match themes and covers. What clients see is your name.')}</p>
</div>
  <div class="track"><div class="pin">
    <div class="seg" role="radiogroup" aria-label="${t('主题', 'Theme')}">${looks.map(([k, name], i) => `<label><input type="radio" name="look" value="${k}"${i ? '' : ' checked'}><span>${name}</span></label>`).join('')}</div>
    <div class="rise" aria-hidden="true">${mac}${phone('roll', album('cover', brief, pair))}</div>
    <p class="about">${looks.map(([k, , text]) => `<span class="${k}">${text}</span>`).join('')}</p></div></div></section>

<section class="bits"><div class="wrap"><h2 class="rise">${tidy(t('小细节，也想好了。', 'The details are taken care of.'))}</h2>
  <ul>${details.map(([i, a, b]) => `<li class="rise">${icon(i)}<h3>${a}</h3><p>${b}</p></li>`).join('')}</ul></div></section>

<section class="price" id="price"><div class="wrap rise"><h2>${tidy(t('测试期间，全部免费。', 'Free while we’re in beta.'))}</h2>
  <dl>${[[`${quota_gb} GB`, t('每个账号的空间', 'of space per account')], [t('不限', 'Unlimited'), t('相册数量', 'galleries')], [t('全部', 'Every'), t('功能都能用', 'feature included')]].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>
  <div class="cta">${cta}</div>
  <p class="note">${seats <= 20 ? `<b>${t(`这一批还有 ${seats} 个名额。`, `${seats} ${seats === 1 ? 'place' : 'places'} left in this round.`)}</b> ` : ''}${t('以后如果收费，会提前通知，不会自动扣钱。', 'If pricing changes we’ll tell you first. Nothing is ever charged automatically.')}</p></div></section>

<section class="faq"><div class="wrap"><h2 class="rise">${tidy(t('常见问题。', 'Questions, answered.'))}</h2>
  <div>${faq.map(([a, b]) => `<details><summary>${a}</summary><p>${b}</p></details>`).join('')}</div></div></section>`;
  };
};
