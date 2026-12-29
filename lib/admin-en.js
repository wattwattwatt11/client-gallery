// 后台的英文版：由 admin.html 换掉文案产生，中文版不受影响。
// PAGE：页面里的原文片段 → 英文（可以带 ${} 代码，长的优先，前后不能还连着汉字）
// SERVER：服务器送来的句子 → 英文；{t} 会再翻译一次，{g} 等其他变量照原样；{n:photo:photos} 按数量选单复数
const PAGE = require('./admin-en-page.js');
const SERVER = {
  // 人
  '主客户': 'Client', '亲友': 'Family', '摄影师': 'You', '访客': 'Visitor', '摄影师归档': 'You',
  // 影片
  '服务器还没有安装影片处理工具（ffmpeg），暂时不能上传影片': 'Video processing (ffmpeg) isn’t installed on the server, so videos can’t be uploaded yet',
  '影片只能上传 MP4 或 MOV': 'Videos must be MP4 or MOV', '这个文件是空的': 'This file is empty', '影片太大了，最多 {n} GB': 'This video is too large. The limit is {n} GB',
  '找不到要更新的影片': 'Video to update not found', '已经有另一部影片叫 {g}': 'There is already another video named {g}', '找不到这个上传，请重新选择影片': 'Upload not found. Please choose the video again', '上传中断，请再试一次': 'Upload interrupted. Please try again',
  '读不到这部影片，文件可能不完整，或不是 MP4 / MOV': 'This video can’t be read. The file may be incomplete, or not MP4 / MOV', '这个文件里没有影片画面': 'This file has no video picture', '影片太长了，最多 4 小时': 'This video is too long. The limit is 4 hours',
  '影片处理失败，请重新导出成 MP4（H.264）再上传': 'Processing failed. Please export as MP4 (H.264) and upload again', '这部影片已经上传完了': 'This video is already uploaded', '上传位置不对': 'Upload position mismatch', '这一段太大了': 'This part is too large', '没有收到内容': 'Nothing was received',
  '动图和照片不能互相替换，请另外上传': 'An animated image and a photo can’t replace each other. Please upload it separately',
  // 待办与进度
  '客户申请修改选片': 'Client asked to change the selection',
  '新提交 {n} 张，待确认': '{n:photo:photos} submitted, please confirm',
  '{n} 张待微调': '{n:photo needs:photos need} edits',
  '{n} 条新备注': '{n:new note:new notes}',
  '{n} 张精修待关联原片': '{n:retouched photo:retouched photos} not matched to an original',
  '客户标记了 {n} 张微调，还没提交': 'Client marked {n:photo:photos} for edits, not submitted yet',
  '已交付，客户还没回来看': 'Delivered, client hasn’t been back yet',
  '{n} 张已更新，等客户确认': '{n:photo:photos} updated, waiting for client approval',
  '微调已完成': 'Edits complete', '已全部交付': 'All delivered',
  '精修中 {a} / {b}': 'Retouching {a} / {b}', '重选中，已选 {n} 张': 'Reselecting, {n} chosen',
  '选片中 {a} / {b}': 'Selecting {a} / {b}', '选片中 {n}': 'Selecting, {n} chosen',
  '等客户选片': 'Waiting for client selection', '还没上传照片': 'No photos uploaded yet', '不需要选片': 'No selection needed',
  // 通知
  '{g}：精修已全部交付': '{g}: all retouched photos delivered',
  '客户选的 {n} 张都有成片了，可以通知客户来看。': 'All {n:selected photo:selected photos} are retouched. You can let the client know.',
  '{g}：客户写了选片备注': '{g}: new selection notes', '{g}：客户写了微调说明': '{g}: new edit requests',
  '{n} 张照片有新的选片备注。': 'New notes on {n:photo:photos}.', '{n} 张照片有新的微调说明。': 'New edit requests on {n:photo:photos}.',
  '{g}：客户提交了微调': '{g}: client submitted edit requests', '{n} 张精修需要调整。': '{n:retouched photo needs:retouched photos need} changes.',
  '{g}：客户确认微调完成': '{g}: client approved all edits', '{n} 张微调都确认好了。': '{n:edit:edits} approved.',
  '{g}：客户回复了备注': '{g}: client replied', '{g}：客户还想再调整': '{g}: client wants more changes', '{n} 张照片有新的留言。': 'New messages on {n:photo:photos}.',
  '{g}：客户提交了选片': '{g}: client submitted their selection', '共 {n} 张。': '{n:photo:photos} in total.', '共 {n} 张，其中 {m} 张有备注。': '{n:photo:photos} in total, {m} with notes.',
  '{g}：客户申请修改选片': '{g}: client asked to change the selection', '客户没有写原因。': 'No reason given.',
  '{g}：客户下载连续失败': '{g}: client downloads keep failing', '{t}（{n} 张）：{e}': '{t} ({n:photo:photos}): {e}',
  // 下载
  '精修成片': 'Retouched photos', '调色原片': 'Originals', '精修成片 + 调色原片': 'Retouched + originals', '客户选片': 'Selected photos',
  '{t} · {n} 张': '{t} · {n:photo:photos}', '有照片文件找不到': 'A photo file is missing', '服务器重启，打包中断': 'Server restarted while preparing',
  '没有对应原片': 'No matching original', '第 {n} 版': 'Version {n}', '已更新到第 {n} 版': 'Updated to version {n}', '客户已确认': 'Approved by client',
  // 错误
  '请先登录': 'Please sign in', '密码错误': 'Wrong password', '输错太多次，请 15 分钟后再试': 'Too many attempts. Please try again in 15 minutes',
  '相册不存在': 'Gallery not found', '相册在回收站里，请先恢复': 'This gallery is in the trash. Restore it first', '请填写标题': 'Please enter a title',
  'Logo 不能超过 10 MB': 'The logo can’t be larger than 10 MB', '没有文件': 'No file received', '读不懂这个图片，请用 PNG、JPG、WebP 或 SVG': 'Can’t read this image. Please use PNG, JPG, WebP or SVG',
  '邮箱格式不对：{v}': 'Invalid email address: {v}', '最多 10 个邮箱': 'Up to 10 email addresses', '服务器还没有设置发信邮箱': 'The server has no outgoing email set up yet',
  '请先填写并保存收件邮箱': 'Enter and save a recipient email first', '发送失败：{v}': 'Sending failed: {v}', '密码至少 4 位': 'The password needs at least 4 characters',
  '无效的天数': 'Invalid number of days', '无效的操作': 'Invalid action', '链接不存在': 'Link not found', '客户还没有提交选片': 'The client hasn’t submitted a selection yet',
  '还没有上传精修': 'No retouched photos uploaded yet', '请写下回复内容': 'Please write a reply', '找不到这个微调': 'Edit request not found', '无效的状态': 'Invalid status',
  '请告诉客户为什么没办法处理': 'Please tell the client why it can’t be done', '请填写文件夹名称': 'Please enter a folder name', '文件夹不存在': 'Folder not found',
  '欢迎文字最多 {n} 字': 'The welcome text can be up to {n} characters', '拍摄故事最多 {n} 字': 'The story can be up to {n} characters',
  '无效的排序方式': 'Invalid sort order', '无效的设置：{v}': 'Invalid setting: {v}', '回收站里没有这个相册': 'This gallery isn’t in the trash', '标题不对，没有删除': 'The title doesn’t match. Nothing was deleted',
  '这些照片已经不在了': 'These photos are already gone', '照片不存在': 'Photo not found', '找不到对应的原片': 'Matching original not found', '找不到这个版本': 'Version not found', '这个版本的文件已经不在了': 'The file for this version is gone',
  '已经有另一张照片叫 {v}': 'Another photo is already named {v}', '找不到要合并的成片': 'Photo to merge into not found', '这张已经有客户的微调记录，不能合并': 'This photo already has client edit requests and can’t be merged',
  '文字太长（最多 {n} 字）：{v}': 'Text too long (up to {n} characters): {v}', '邮箱格式不对': 'Invalid email address', '网址格式不对：{v}': 'Invalid web address: {v}', '颜色格式不对，例如 #8a5a14': 'Invalid colour. Example: #8a5a14',
  '背景颜色太深，字会看不清楚，请选浅一点的': 'This background is too dark to read text on. Please pick a lighter one',
  '邮箱或密码不对': 'Wrong email or password', '请先到邮箱点确认链接，再回来登录': 'Please open the confirmation link in your email first, then sign in', '这个账号已经注销，30 天内可以联系我们恢复': 'This account is closed. Contact us within 30 days to restore it', '这个账号已经停用，请联系我们': 'This account is suspended. Please contact us',
  '太频繁了，请一小时后再试': 'Too many requests. Please try again in an hour', '通知只能寄到你注册的邮箱': 'Notifications can only go to your account email', '空间已经用完，请先删除不需要的相册（回收站里的也算），或联系我们加大空间': 'You’re out of space. Delete galleries you don’t need (the trash counts too), or contact us for more', '服务器空间暂时不足，请稍后再试': 'The server is low on space. Please try again later', '只能上传 JPG、PNG、TIFF、WebP 照片或 GIF 动图': 'Only JPG, PNG, TIFF or WebP photos and animated GIFs can be uploaded', '无法处理该图片：{v}': 'Couldn’t process this image: {v}',
  '目前没有开放注册': 'Sign-up is closed right now', '请填写工作室名称': 'Please enter your studio name', '密码至少 8 位': 'The password needs at least 8 characters', '密码太长': 'This password is too long', '请先阅读并同意服务条款和隐私政策': 'Please accept the Terms and Privacy Policy', '确认邮件没寄出去，请稍后再试': 'We couldn’t send the confirmation email. Please try again later', '这个链接已经用过或过期了，请重新申请': 'This link has expired or was already used. Please request a new one', '密码不对。忘了的话，可以用「忘记密码」重新设定': 'Wrong password. If you forgot it, use “Forgot password” to set a new one',
  '站长密码要在服务器上更改': 'The owner password is changed on the server', '目前的密码不对': 'Your current password is wrong', '站长账号不能注销': 'The owner account can’t be closed', '只有站长可以使用': 'Only the site owner can use this', '请填写平台名称': 'Please enter a platform name', '名额要在 1 到 10000 之间': 'Places must be between 1 and 10000', '空间要在 0.1 到 10000 GB 之间': 'Space must be between 0.1 and 10000 GB', '找不到这个相册。请贴上你自己相册的主客户链接，而且不能有密码': 'Gallery not found. Paste the client link of one of your own galleries, without a password', '这个邮箱已经注册过了': 'This email is already registered',
  '服务器还没有设置发信邮箱，注册的人收不到确认邮件，所以还不能开放': 'The server has no outgoing email yet, so people couldn’t receive their confirmation. Sign-up can’t open yet', '请先填写联系邮箱，条款和隐私政策里会用到': 'Enter a contact email first. It’s used in the terms and privacy policy', '找不到这个账号': 'Account not found', '新摄影师注册：{v}': 'New photographer: {v}', '摄影师注销了账号：{v}': 'Photographer closed their account: {v}', '相册通知测试': 'Gallery notification test', '收到这封邮件，代表通知已经设置好了。': 'If you can read this, notifications are working.',
  '无效的主题': 'Invalid theme', '无效的字体': 'Invalid font', '无效的语言': 'Invalid language',
};

// 这一段会原样放进英文页面里执行
function runtime(dict) {
  const N = (n, one, many = one + 's') => `${n} ${+n === 1 ? one : many}`;
  const list = Object.entries(dict).filter(([k]) => k.includes('{')).map(([k, v]) => [new RegExp('^' + k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, x) => (/^[abnm]$/.test(x) ? `(?<${x}>\\d+)` : `(?<${x}>[^]+)`)) + '$'), v]);
  function T(s) {
    if (typeof s !== 'string') return s;
    if (Object.hasOwn(dict, s)) return dict[s];
    for (const [re, v] of list) {
      const m = re.exec(s);
      if (m) return v.replace(/\{(\w+)(?::([^:}]*):([^}]*))?\}/g, (_, x, one, many) => (one ? N(m.groups[x], one, many) : x === 't' ? T(m.groups[x]) : m.groups[x]));
    }
    return s;
  }
  return { T, N };
}

const HAN = '[\\u4e00-\\u9fff]';
const ZH_T = 'const T = (s) => s;';
function page(html) {
  if (!html.includes(ZH_T)) throw new Error('admin.html 里找不到 T');
  const map = new Map(PAGE), isHan = new RegExp(HAN);
  const keys = [...map.keys()].sort((a, b) => b.length - a.length).map((k) =>
    (isHan.test(k[0]) ? `(?<!${HAN})` : '') + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (isHan.test(k.at(-1)) ? `(?!${HAN})` : ''));
  return html.replace(new RegExp(keys.join('|'), 'g'), (k) => map.get(k))
    .replace(ZH_T, () => `const { T, N } = (${runtime})(${JSON.stringify(SERVER).replace(/</g, '\\u003c')});`);
}
module.exports = { PAGE, SERVER, page, ...runtime(SERVER) };
