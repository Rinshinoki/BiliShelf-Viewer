// v1.3.0 feature ② 自定义标签 + feature ③ 导出 自测（由 viewer-selftest.mjs 注入）。
// 期望值独立推算；持久化经直接读取 IndexedDB（BiliShelfViewer/kv/current）核对，不复用查看器内部函数。
async function runTagsExportTest() {
  const sel = (s) => (/^[#.[]/.test(s) || /[\s:>]/.test(s) ? s : '#' + s);
  const $ = (s) => document.querySelector(sel(s));
  const $$ = (s) => [...document.querySelectorAll(sel(s))];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const app = window.BiliShelfApp;
  const toast = () => $('#toast').hidden ? '' : $('#toast').textContent;
  const confirms = [];
  window.confirm = (m) => { confirms.push(String(m)); return true; };

  // 独立读取 IndexedDB 中持久化的 current 记录（与查看器同库同店，但代码独立）。
  const readCurrent = () => new Promise((resolve, reject) => {
    const req = indexedDB.open('BiliShelfViewer', 1);
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('kv', 'readonly');
        const get = tx.objectStore('kv').get('current');
        get.onsuccess = () => { resolve(get.result || null); db.close(); };
        get.onerror = () => { reject(get.error); db.close(); };
      } catch (e) { reject(e); db.close(); }
    };
    req.onerror = () => reject(req.error);
  });

  // 构造一个满足 validateData 的小库夹具。
  const vid = (id, bvid, title) => ({
    id, bvid, title, uploader: 'UP' + id, coverUrl: 'https://i0.hdslb.com/bfs/archive/' + id + '.jpg',
    description: '', uploaderSpaceUrl: '', bvidUrl: 'https://www.bilibili.com/video/' + bvid + '/',
    publishAt: null, publishAtText: '', favoriteAt: null, favoriteAtText: '', isInvalid: false,
    deletedAt: null, createdAt: 1, updatedAt: 1, folderCount: 1
  });
  const fixture = {
    meta: { version: 'v1', exportedAt: 1, exportedAtText: '1970-01-01 08:00:01', source: 'bilishelf-extension-local' },
    folders: [{ id: 1, name: '夹A', description: '', remoteMediaId: null, sortOrder: 1, deletedAt: null, createdAt: 1, updatedAt: 1, groupName: null }],
    videos: [vid(1, 'BV1testaaaaa', '视频甲'), vid(2, 'BV1testbbbbb', '视频乙')],
    folderItems: [{ id: 1, folderId: 1, videoId: 1, addedAt: 1000, addedAtText: '' }, { id: 2, folderId: 1, videoId: 2, addedAt: 2000, addedAtText: '' }],
    tags: [{ id: 1, name: '系统标签', type: 'system', createdAt: 1 }, { id: 2, name: '旧自定义', type: 'custom', createdAt: 1 }],
    videoTags: [{ id: 1, videoId: 1, tagId: 1 }, { id: 2, videoId: 1, tagId: 2 }],
    articleFolders: [], followedUps: [], comments: [], articles: []
  };
  await app.importJsonText(JSON.stringify(fixture), 'fixture.json');
  await wait(100);
  check('②夹具：导入小库成功（2 视频/2 标签）', app.getSnapshot().hasData);

  // 打开视频甲详情 → 管理标签对话框。
  $('#bottomNav [data-nav="all"]').click(); await wait(100);
  $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith('视频甲')).querySelector('.video-main').click();
  await wait(100);
  check('②详情：存在“管理标签”按钮，且反查 tag-chip 文字未被改动',
    Boolean($('#detailContent .tag-manage-open')) && $$('#detailContent .tag-chip').map((n) => n.textContent).sort().join('|') === '旧自定义|系统标签',
    $$('#detailContent .tag-chip').map((n) => n.textContent));
  $('#detailContent .tag-manage-open').click(); await wait(80);
  check('②管理标签对话框打开，系统标签标记不可编辑、自定义标签可移除',
    $('videoTagDialog').open && $('#videoTagList').textContent.includes('系统 · 不可编辑') && $('#videoTagList').textContent.includes('旧自定义') && $$('#videoTagList button').some((b) => b.textContent === '移除'),
    $('#videoTagList').textContent);

  // 添加新自定义标签。
  $('videoTagInput').value = '新标签';
  $('videoTagAddBtn').click(); await wait(150);
  let cur = await readCurrent();
  const newTag = cur.data.tags.find((t) => t.name === '新标签');
  check('②添加：创建全局 custom 标签“新标签”（id 唯一）并持久化到 IndexedDB',
    Boolean(newTag) && newTag.type === 'custom' && cur.data.tags.filter((t) => t.name === '新标签').length === 1, newTag);
  check('②添加：视频甲获得“新标签”关联（videoTags 持久化）',
    cur.data.videoTags.some((vt) => vt.videoId === 1 && vt.tagId === newTag.id), cur.data.videoTags);
  check('②添加：详情新增“新标签”反查 chip', $$('#detailContent .tag-chip').map((n) => n.textContent).includes('新标签'));
  let vErr = null; try { await app.validateData(cur.data); } catch (e) { vErr = String(e?.message || e); }
  check('②添加：编辑后整库仍通过 validateData', vErr === null, vErr);

  // 重复添加同名 → 复用，不产生重复标签/关联。
  $('videoTagInput').value = '新标签';
  $('videoTagAddBtn').click(); await wait(120);
  cur = await readCurrent();
  check('②复用：同名 custom 标签不重复创建、关联不重复',
    cur.data.tags.filter((t) => t.name === '新标签').length === 1 && cur.data.videoTags.filter((vt) => vt.videoId === 1 && vt.tagId === newTag.id).length === 1);

  // 与系统标签同名 → 拒绝新建。
  $('videoTagInput').value = '系统标签';
  $('videoTagAddBtn').click(); await wait(120);
  cur = await readCurrent();
  check('②同名守卫：与系统标签同名时拒绝新建 custom',
    !cur.data.tags.some((t) => t.name === '系统标签' && t.type === 'custom') && toast().includes('同名'), toast());

  // 移除视频甲的“新标签”关联（全局标签保留）。
  $$('#videoTagList button').find((b) => b.textContent === '移除' && b.closest('.tag-manage-row').textContent.includes('新标签')).click();
  await wait(150);
  cur = await readCurrent();
  check('②移除：仅删除该视频关联，全局 custom 标签保留',
    !cur.data.videoTags.some((vt) => vt.videoId === 1 && vt.tagId === newTag.id) && cur.data.tags.some((t) => t.id === newTag.id));
  $('videoTagDialog').close(); await wait(50);

  // 设置页：管理自定义标签（重命名 + 删除）。
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('②设置：存在“管理自定义标签”按钮与“导出 JSON”按钮', Boolean($('#manageTagsBtn')) && Boolean($('#exportSettingsBtn')));
  $('#manageTagsBtn').click(); await wait(80);
  check('②自定义标签对话框列出 custom 标签（含使用次数）', $('customTagsDialog').open && $('#customTagList').textContent.includes('旧自定义') && $('#customTagList').textContent.includes('新标签'), $('#customTagList').textContent);
  // 重命名“旧自定义”→“  重命名标签  ”（trim 后 重命名标签）。
  $$('#customTagList button').find((b) => b.textContent === '重命名' && b.closest('.tag-manage-row')?.textContent.includes('旧自定义')).click();
  await wait(80);
  $('renameTagInput').value = '  重命名标签  ';
  $('confirmRenameTagBtn').click(); await wait(150);
  cur = await readCurrent();
  check('②重命名：trim 后更新标签名并持久化', cur.data.tags.some((t) => t.id === 2 && t.name === '重命名标签') && !cur.data.tags.some((t) => t.name === '旧自定义'), cur.data.tags);
  // 删除“新标签”（confirm 已 mock 为 true）。
  const cBefore = confirms.length;
  $$('#customTagList button').find((b) => b.textContent === '删除' && b.closest('.tag-manage-row')?.textContent.includes('新标签')).click();
  await wait(150);
  cur = await readCurrent();
  check('②删除：需确认；删除标签及其全部关联并持久化',
    confirms.length === cBefore + 1 && !cur.data.tags.some((t) => t.id === newTag.id) && !cur.data.videoTags.some((vt) => vt.tagId === newTag.id), confirms.slice(cBefore));
  vErr = null; try { await app.validateData(cur.data); } catch (e) { vErr = String(e?.message || e); }
  check('②删除后整库仍通过 validateData', vErr === null, vErr);
  $('customTagsDialog').close(); await wait(50);

  // ===== ③ 导出：纯构建格式 =====
  const dataNow = (await readCurrent()).data;
  const before = JSON.stringify(dataNow);
  const fixedNow = Date.UTC(2026, 11, 14, 7, 30, 0, 0); // 2026-12-14T07:30:00.000Z
  const payload = app.buildExportPayload(dataNow, fixedNow);
  check('③导出：不修改 state.data（纯构建）', JSON.stringify(dataNow) === before);
  check('③导出：文件名 bilishelf-export-<ISO stamp 冒号点换横杠>.json',
    payload.filename === 'bilishelf-export-2026-12-14T07-30-00-000Z.json', payload.filename);
  const exported = JSON.parse(payload.content);
  check('③导出：meta version=v1、source=bilishelf-extension-local、exportedAt=now',
    exported.meta.version === 'v1' && exported.meta.source === 'bilishelf-extension-local' && exported.meta.exportedAt === fixedNow, exported.meta);
  check('③导出：exportedAtText 为 UTC+8 yyyy-MM-dd HH:mm:ss', exported.meta.exportedAtText === '2026-12-14 15:30:00', exported.meta.exportedAtText);
  check('③导出：含全部 9 个数组，可选数组缺省为 []',
    ['folders', 'articleFolders', 'videos', 'folderItems', 'tags', 'videoTags', 'followedUps', 'comments', 'articles'].every((k) => Array.isArray(exported[k])));
  check('③导出：内容用 2 空格缩进（与插件一致）', payload.content.includes('\n  "meta"'));
  let expErr = null; try { await app.validateData(exported); } catch (e) { expErr = String(e?.message || e); }
  check('③导出：导出结果可被 validateData 接受（往返兼容）', expErr === null, expErr);

  // ===== ③ 导出：原生保存成功路径 =====
  const nativeCalls = [];
  window.BiliShelfNative = { exportJson: (filename, content) => { nativeCalls.push({ filename, content }); return true; } };
  $('#exportSettingsBtn').click(); await wait(200);
  check('③原生导出：调用 exportJson 一次，文件名/内容正确，toast 指向 下载/BiliShelf',
    nativeCalls.length === 1 && /^bilishelf-export-.*\.json$/.test(nativeCalls[0].filename) && JSON.parse(nativeCalls[0].content).meta.source === 'bilishelf-extension-local' && toast().includes('下载/BiliShelf'), { nativeCalls: nativeCalls.length, toast: toast() });

  // ===== ③ 导出：原生失败 → 浏览器 a[download] 降级 =====
  const downloads = [];
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download) { downloads.push({ name: this.download, href: this.href }); return; } return origClick.call(this); };
  let blobText = null;
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = (blob) => { blob.text().then((t) => { blobText = t; }); return origCreate.call(URL, blob); };
  window.BiliShelfNative = { exportJson: () => false };
  $('#exportSettingsBtn').click(); await wait(250);
  check('③降级：原生返回 false 时改用 a[download]，文件名正确',
    downloads.length === 1 && /^bilishelf-export-.*\.json$/.test(downloads[0].name) && toast().includes('浏览器下载'), { downloads, toast: toast() });
  check('③降级：下载 Blob 内容为合法 v1 导出 JSON', blobText !== null && JSON.parse(blobText).meta.version === 'v1');

  // ===== ③ 导出：无桥 → 直接浏览器下载 =====
  delete window.BiliShelfNative;
  downloads.length = 0;
  $('#exportSettingsBtn').click(); await wait(250);
  check('③无桥：直接 a[download] 浏览器下载', downloads.length === 1 && /^bilishelf-export-.*\.json$/.test(downloads[0].name), downloads);
  HTMLAnchorElement.prototype.click = origClick;
  URL.createObjectURL = origCreate;

  info.tagsExport = { checks: checks.length };
  info.totalChecks = checks.length;
  return { checks, info };
}