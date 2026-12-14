// 重新加载查看器后执行的检查（由 viewer-selftest.mjs 注入）：IndexedDB 持久化、主题持久化。
async function runAfterReload() {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const snap = window.BiliShelfApp.getSnapshot();
  check('持久化：重新加载后自动从 IndexedDB 读回真实库（4085 视频）', snap.hasData && $('#foldersContent .hero').textContent.includes('4,085') && $('#storageError').hidden, snap);
  $('#bottomNav [data-nav="all"]').click();
  await new Promise((r) => setTimeout(r, 100));
  check('持久化：重新加载后全部视频为 4085 条', window.BiliShelfApp.getSnapshot().resultCount === 4085);
  check('持久化：主题选择（深色）在重新加载后保留', document.documentElement.dataset.theme === 'dark', document.documentElement.dataset.theme);
  const external = $$('script[src], link[href], iframe, embed[src], object[data], video[src], audio[src], source[src], track[src], use[href^="http"], image[href^="http"]').length;
  check('零外部依赖：页面无外链脚本/样式/iframe', external === 0, external);
  // 图标必须是页面内的内联 SVG：不得引用外部图标库、CDN 或远程图片。
  const styleText = $$('style').map((s) => s.textContent).join('\n');
  // 封面 img（数据里的 hdslb 地址）与详情里的 <a>（数据里的 B 站链接）属于数据内容，不计入“页面依赖”。
  const remoteRefs = $$('[src], [href]').filter((n) => n.tagName !== 'IMG' && n.tagName !== 'A').map((n) => n.getAttribute('src') || n.getAttribute('href')).filter((v) => /^(https?:)?\/\//i.test(v || ''));
  check('零外部依赖：样式无 @import/远程 url()，任何 src/href 都不指向外部地址', !/@import/i.test(styleText) && !/url\(\s*['"]?(?:https?:)?\/\//i.test(styleText) && remoteRefs.length === 0, { remoteRefs });
  const navIcons = $$('#bottomNav .nav-btn > svg');
  check('底部导航：重新加载后 3 个内联 SVG 图标仍存在且为 aria-hidden', navIcons.length === 3 && navIcons.every((s) => s.getAttribute('aria-hidden') === 'true' && s.getAttribute('stroke') === 'currentColor' && s.querySelector('path')), navIcons.length);
  return { checks, info };
}
