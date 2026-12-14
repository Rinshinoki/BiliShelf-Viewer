// v1.5.1 关于信息自测（由 viewer-selftest.mjs 注入）：作者、仓库链接、长按可选、显式复制。
async function runAboutTest() {
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const repo = 'https://github.com/Rinshinoki/BiliShelf-Viewer';
  const upstream = 'https://github.com/TLRKFXE/BiliShelf';
  const copies = [];
  window.BiliShelfNative = { copyText: (text) => { copies.push(text); return true; } };
  $('#bottomNav [data-nav="settings"]').click(); await wait(140);
  const about = $('#aboutCard');
  check('关于：设置页显示作者、版本、仓库和上游地址',
    Boolean(about) && $('#aboutAuthor').textContent.trim() === 'Rinshinoki' &&
    $('#aboutVersion').textContent.includes('1.5.1-debug') && $('#aboutVersion').textContent.includes('versionCode 8') &&
    $('#aboutRepoUrl').textContent.trim() === repo && $('#aboutUpstreamUrl').textContent.trim() === upstream);
  const urlNode = $('#aboutRepoUrl');
  const style = getComputedStyle(urlNode);
  const userSelect = style.userSelect || style.webkitUserSelect || '';
  check('关于：仓库地址是可选文本（长按复制）而不是链接',
    userSelect === 'text' && !urlNode.closest('a') && !urlNode.disabled &&
    style.webkitUserSelect === 'text', { userSelect, webkitUserSelect: style.webkitUserSelect });
  $('#copyRepoUrlBtn').click(); await wait(80);
  check('关于：复制仓库地址按钮调用原生剪贴板且文本精确',
    copies.length === 1 && copies[0] === repo && $('#toast').textContent.includes('项目仓库地址已复制'), copies);
  let clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip.push(t); } }, configurable: true }); } catch (_) {}
  window.BiliShelfNative.copyText = () => false;
  $('#copyRepoUrlBtn').click(); await wait(80);
  check('关于：原生剪贴板不可用时回退网页剪贴板', clip.length === 1 && clip[0] === repo);
  info.about = { checks: checks.length, repoUrl: repo, copies: copies.length };
  return { checks, info };
}
