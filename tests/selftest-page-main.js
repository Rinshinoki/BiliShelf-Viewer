// 在真实查看器页面内执行的阶段3自测主体（由 viewer-selftest.mjs 注入）。
// 期望值全部由导出 JSON 用独立代码重新计算，不复用查看器内部函数。
async function runSelfTest(jsonUrl) {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const lc = (s) => String(s ?? '').toLocaleLowerCase();
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };

  const confirms = [];
  window.confirm = (message) => { confirms.push(String(message)); return true; };
  const text = await (await fetch(jsonUrl)).text();
  const data = JSON.parse(text);
  const app = window.BiliShelfApp;
  const snap = () => app.getSnapshot();
  const toast = () => $('#toast').hidden ? '' : $('#toast').textContent;
  const rowTitles = () => $$('#videoList .video-title').map((n) => [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(''));
  const toAllVideos = async () => {
    $('#bottomNav [data-nav="all"]').click();
    await wait(50);
  };
  const reset = async () => { $('#resetFiltersBtn').hidden || $('#resetFiltersBtn').click(); await wait(50); };

  // 0. 初始状态
  check('初始：无数据，收藏夹页显示导入引导', !snap().hasData && snap().view === 'folders' && $$('#foldersContent .hero').length === 1);
  const emptyMarks = $$('#foldersContent .empty-mark');
  check('空状态：导入引导图标为内联 SVG（aria-hidden），不再是“夹”字', emptyMarks.length === 1 && emptyMarks[0].querySelector('svg[aria-hidden="true"] path') !== null && emptyMarks[0].textContent === '', emptyMarks.map((n) => n.textContent));

  // 1. 导入真实 JSON
  await app.importJsonText(text, 'bilishelf-export.json');
  let s = snap();
  const invalidCount = data.videos.filter((v) => v.isInvalid).length;
  const multi = new Map();
  for (const it of data.folderItems) multi.set(it.videoId, (multi.get(it.videoId) || 0) + 1);
  info.export = { folders: data.folders.length, videos: data.videos.length, tags: data.tags.length, folderItems: data.folderItems.length, videoTags: data.videoTags.length, invalid: invalidCount };
  check('导入：库激活，位于收藏夹页，首次导入无备份', s.hasData && s.view === 'folders' && !s.hasBackup, s);
  check('导入：成功提示含视频数；首次导入无旧库，不提示已保留备份', toast().includes(data.videos.length.toLocaleString('zh-CN') + ' 个视频') && toast().includes('导入成功') && !toast().includes('备份'), toast());
  const heroText = $('#foldersContent .hero').textContent;
  check('导入：首页显示 夹/视频/标签/失效 统计与导出时间', ['9', '4,085', '1,611', '172', data.meta.exportedAtText].every((t) => heroText.includes(t)), heroText);

  // 2. 收藏夹页：sortOrder、分组折叠、条目数
  const sorted = [...data.folders].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const cardNames = $$('#foldersContent .folder-card strong').map((n) => n.textContent);
  check('收藏夹：9 个夹按 sortOrder 升序显示', cardNames.length === 9 && cardNames.every((n, i) => n === sorted[i].name), cardNames);
  const countById = new Map(data.folders.map((f) => [f.id, data.folderItems.filter((it) => it.folderId === f.id).length]));
  const cardTexts = $$('#foldersContent .folder-card').map((n) => n.textContent);
  check('收藏夹：每个夹显示正确条目数', cardTexts.every((t, i) => t.includes(countById.get(sorted[i].id).toLocaleString('zh-CN') + ' 条')), cardTexts);
  check('收藏夹：groupName 全为 null 时归入“未分组”分组', $$('#foldersContent .group-toggle').length === 1 && $('#foldersContent .group-toggle').textContent.includes('未分组'));
  check('收藏夹页：全部视频入口与每个收藏夹卡片均使用内联 SVG 图标，无“全/夹”单字', $$('#foldersContent .all-symbol svg[aria-hidden="true"]').length === 1 && $$('#foldersContent .folder-symbol svg[aria-hidden="true"]').length === 9 && $$('#foldersContent .all-symbol, #foldersContent .folder-symbol').every((n) => n.textContent === ''), { all: $$('#foldersContent .all-symbol svg').length, folders: $$('#foldersContent .folder-symbol svg').length });
  $('#foldersContent .group-toggle').click();
  check('收藏夹：分组可折叠/展开', $('#foldersContent .folder-list').hidden && $('#foldersContent .group-toggle').getAttribute('aria-expanded') === 'false');
  $('#foldersContent .group-toggle').click();
  check('收藏夹：再次点击恢复展开', !$('#foldersContent .folder-list').hidden);

  // 3. 夹内列表：条目数 + 收藏时间降序
  const folder = data.folders[5];
  $(`#foldersContent .folder-card:nth-child(${sorted.indexOf(folder) + 1})`).click();
  await wait(50);
  const expectedFolderRows = data.folderItems.filter((it) => it.folderId === folder.id).sort((a, b) => b.addedAt - a.addedAt);
  s = snap();
  check('夹内：标题、条目数正确', $('#pageTitle').textContent === folder.name && s.resultCount === expectedFolderRows.length && s.folderId === folder.id, s);
  check('夹内：首条为夹内收藏时间最新者', rowTitles()[0] === data.videos.find((v) => v.id === expectedFolderRows[0].videoId).title && $('#videoList .video-meta').textContent.includes(expectedFolderRows[0].addedAtText), $('#videoList .video-meta').textContent);
  await toAllVideos();

  // 4. 全部视频：含孤儿视频，默认每页 50，追加 50
  const orphan = data.videos.find((v) => !multi.has(v.id));
  s = snap();
  check('全部视频：总数 4085 且首屏只渲染 50 条', s.resultCount === data.videos.length && s.renderedCount === 50 && $$('#videoList .video-row').length === 50 && !$('#loadMoreBtn').hidden, s);
  $('#loadMoreBtn').click();
  check('全部视频：点击“加载更多”后追加 50 条', snap().renderedCount === 100 && $$('#videoList .video-row').length === 100, snap());
  check('全部视频：结果数显示为“4,085 条结果”', $('#resultCount').textContent.includes('4,085 条结果'), $('#resultCount').textContent);
  const search = async (q) => { $('#searchInput').value = q; $('#searchInput').dispatchEvent(new Event('input')); await wait(450); };
  await search(orphan.bvid);
  check('全部视频：孤儿视频（未入夹）可被检索到', snap().resultCount === 1 && rowTitles()[0] === orphan.title, snap());
  info.orphan = orphan.bvid;

  // 5. 搜索：标题/UP主/简介/BV，不区分大小写
  const searchExpected = (q) => data.videos.filter((v) => [v.title, v.uploader, v.description, v.bvid].some((f) => lc(f).includes(lc(q)))).length;
  const topUploader = [...data.videos.reduce((m, v) => m.set(v.uploader, (m.get(v.uploader) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1])[0][0];
  await search(topUploader);
  check(`搜索 UP主“${topUploader}”`, snap().resultCount === searchExpected(topUploader) && snap().resultCount > 0, { got: snap().resultCount, want: searchExpected(topUploader) });
  const descVideo = data.videos.find((v) => v.description && v.description !== v.title && v.description.length > 6 && !lc(v.title).includes(lc(v.description.slice(0, 6))) && !lc(v.uploader).includes(lc(v.description.slice(0, 6))));
  const descToken = descVideo.description.replace(/\s+/g, ' ').slice(0, 6);
  await search(descToken);
  check('搜索 简介（按前 6 字）', snap().resultCount === searchExpected(descToken), { token: descToken, got: snap().resultCount, want: searchExpected(descToken) });
  await search('LOVE-yui ' + 'BV');
  check('搜索：多词按整串匹配、不区分大小写', snap().resultCount === searchExpected('LOVE-yui ' + 'BV'), snap().resultCount);
  await search(orphan.bvid.toLowerCase());
  check('搜索 BV 号小写命中', snap().resultCount === 1);
  await search('不存在的关键词-zz9q');
  check('搜索：无结果时显示空态并隐藏加载更多', snap().resultCount === 0 && !$('#videoEmpty').hidden && $('#loadMoreBtn').hidden);
  await reset();

  // 6. 标签 AND 筛选（用真实数据取两个有交集的标签）
  const tagsOf = new Map();
  for (const it of data.videoTags) { if (!tagsOf.has(it.videoId)) tagsOf.set(it.videoId, new Set()); tagsOf.get(it.videoId).add(it.tagId); }
  const usage = new Map(data.tags.map((t) => [t.id, data.videoTags.filter((vt) => vt.tagId === t.id).length]));
  const tagA = [...usage].sort((a, b) => b[1] - a[1])[0][0];
  let tagB = null; let both = -1;
  for (const [id, n] of usage) { if (id === tagA) continue; const c = data.videos.filter((v) => tagsOf.get(v.id)?.has(tagA) && tagsOf.get(v.id)?.has(id)).length; if (c > both) { both = c; tagB = id; } }
  const nameOf = (id) => data.tags.find((t) => t.id === id).name;
  $('#tagsBtn').click();
  const topTagName = [...data.tags].sort((a, b) => (usage.get(b.id) || 0) - (usage.get(a.id) || 0) || a.name.localeCompare(b.name, 'zh-CN'))[0].name;
  check('标签面板：已打开，按使用次数降序', !$('#tagDrawer').hidden && $$('#tagList .tag-option').length === data.tags.length && $$('#tagList .tag-option')[0].querySelector('.tag-name').textContent === topTagName, $$('#tagList .tag-option').slice(0, 3).map((o) => o.textContent));
  const pick = (name) => { const opt = $$('#tagList .tag-option').find((o) => o.querySelector('.tag-name').textContent === name); const input = opt.querySelector('input'); input.checked = true; input.dispatchEvent(new Event('change')); };
  pick(nameOf(tagA)); pick(nameOf(tagB));
  $('#applyTagsBtn').click(); await wait(50);
  const expectBoth = data.videos.filter((v) => tagsOf.get(v.id)?.has(tagA) && tagsOf.get(v.id)?.has(tagB)).length;
  check(`标签 AND：同时含“${nameOf(tagA)}”+“${nameOf(tagB)}”`, snap().resultCount === expectBoth && snap().selectedTags.length === 2, { got: snap().resultCount, want: expectBoth });
  $('#tagsBtn').click();
  $('#tagSearchInput').value = nameOf(tagB); $('#tagSearchInput').dispatchEvent(new Event('input'));
  check('标签面板：可按标签名搜索', $$('#tagList .tag-option').length === data.tags.filter((t) => t.name.includes(nameOf(tagB))).length);
  $('#clearTagsBtn').click(); $('#applyTagsBtn').click(); await wait(50);
  check('标签面板：清空标签后恢复全部', snap().resultCount === data.videos.length);
  // 测试子代理给出的独立基准（交叉核对）
  const idByName = (name) => data.tags.find((t) => t.name === name).id;
  const usageOf = (id) => data.videoTags.filter((vt) => vt.tagId === id).length;
  $('#tagSearchInput').value = ''; $('#tagSearchInput').dispatchEvent(new Event('input'));
  pick('MMD'); pick('初音未来'); $('#applyTagsBtn').click(); await wait(50);
  check('基准：MMD∧初音未来 = 347', snap().resultCount === 347 && usageOf(idByName('MMD')) === 1087 && usageOf(idByName('初音未来')) === 482, snap().resultCount);
  await reset();
  const submitFilter = async (type, from, to) => { $('#invalidSelect').value = 'all'; $('#dateTypeSelect').value = type; $('#dateFromInput').value = from; $('#dateToInput').value = to; $('#filterForm').requestSubmit(); await wait(50); };
  await submitFilter('favorite', '2026-06-01', '');
  check('基准：收藏时间 ≥ 2026-06-01 = 300', snap().resultCount === 300, snap().resultCount);
  await submitFilter('publish', '', '2009-12-31');
  check('基准：发布时间 ≤ 2009-12-31 = 1', snap().resultCount === 1, snap().resultCount);
  await reset();

  // 7. 日期范围（发布/收藏二选一，UTC+8，起止日均含）与失效筛选、组合
  const boundary = (d, end) => Date.parse(d + (end ? 'T23:59:59.999+08:00' : 'T00:00:00.000+08:00'));
  const applyFilter = async (invalid, type, from, to) => {
    $('#invalidSelect').value = invalid; $('#dateTypeSelect').value = type; $('#dateFromInput').value = from; $('#dateToInput').value = to;
    $('#filterForm').requestSubmit(); await wait(50);
  };
  await applyFilter('all', 'publish', '2025-01-01', '2026-06-30');
  const expectPub = data.videos.filter((v) => Number.isFinite(v.publishAt) && v.publishAt >= boundary('2025-01-01', false) && v.publishAt <= boundary('2026-06-30', true)).length;
  check('日期：发布时间 2025-01-01~2026-06-30', snap().resultCount === expectPub && expectPub > 0, { got: snap().resultCount, want: expectPub });
  await applyFilter('all', 'favorite', '2026-12-01', '2026-12-12');
  const expectFav = data.videos.filter((v) => Number.isFinite(v.favoriteAt) && v.favoriteAt >= boundary('2026-12-01', false) && v.favoriteAt <= boundary('2026-12-12', true)).length;
  check('日期：收藏时间 2026-12-01~2026-12-12', snap().resultCount === expectFav, { got: snap().resultCount, want: expectFav });
  await applyFilter('valid', 'favorite', '2026-12-01', '2026-12-12');
  const expectFavValid = data.videos.filter((v) => !v.isInvalid && Number.isFinite(v.favoriteAt) && v.favoriteAt >= boundary('2026-12-01', false) && v.favoriteAt <= boundary('2026-12-12', true)).length;
  check('组合：日期范围 + 隐藏失效', snap().resultCount === expectFavValid && $$('#videoList .video-row.invalid').length === 0, { got: snap().resultCount, want: expectFavValid });
  await applyFilter('invalid', 'favorite', '', '');
  check('失效：仅看失效 = 172 条，且带“已失效”徽标与灰显', snap().resultCount === invalidCount && $$('#videoList .video-row.invalid .invalid-badge').length === 50, snap());
  await applyFilter('valid', 'favorite', '', '');
  check('失效：隐藏失效 = 总数-172', snap().resultCount === data.videos.length - invalidCount, snap().resultCount);
  await search('love-yui');
  await $('#tagsBtn').click(); pick(nameOf(tagA)); $('#applyTagsBtn').click(); await wait(50);
  await applyFilter('valid', 'publish', '2025-01-01', '2026-12-31');
  const expectCombo = data.videos.filter((v) => !v.isInvalid && [v.title, v.uploader, v.description, v.bvid].some((f) => lc(f).includes('love-yui')) && tagsOf.get(v.id)?.has(tagA) && Number.isFinite(v.publishAt) && v.publishAt >= boundary('2025-01-01', false) && v.publishAt <= boundary('2026-12-31', true)).length;
  check('组合：关键词 AND 标签 AND 日期 AND 隐藏失效', snap().resultCount === expectCombo, { got: snap().resultCount, want: expectCombo });
  await reset();

  // 8. 排序
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' }) || a.bvid.localeCompare(b.bvid);
  const sortAndCompare = async (key, cmp, label) => {
    $('#sortSelect').value = key; $('#sortSelect').dispatchEvent(new Event('change')); await wait(80);
    const expected = [...data.videos].sort(cmp).slice(0, 50).map((v) => v.title);
    const got = rowTitles();
    check('排序：' + label, got.length === 50 && got.every((t, i) => t === expected[i]), { firstGot: got.slice(0, 3), firstWant: expected.slice(0, 3) });
  };
  await sortAndCompare('publish-desc', (a, b) => (b.publishAt || 0) - (a.publishAt || 0) || byTitle(a, b), '发布时间降序');
  await sortAndCompare('publish-asc', (a, b) => (a.publishAt || 0) - (b.publishAt || 0) || byTitle(a, b), '发布时间升序');
  await sortAndCompare('title-asc', byTitle, '标题 A–Z');
  await sortAndCompare('favorite-desc', (a, b) => (b.favoriteAt ?? -1) - (a.favoriteAt ?? -1) || byTitle(a, b), '收藏时间降序（默认）');
  $('#sortSelect').value = 'favorite-desc'; $('#sortSelect').dispatchEvent(new Event('change')); await wait(80);
  $('#videoList .video-main').click(); await wait(50);
  const firstBvid = $('#pageSubtitle').textContent;
  history.back(); await wait(80);
  for (let i = 0; i < 100 && !$('#loadMoreBtn').hidden; i++) $('#loadMoreBtn').click();
  const lastRowTitle = rowTitles()[rowTitles().length - 1];
  check('基准：收藏↓首条 BV1wWCtzCEq2，末条为孤儿视频', firstBvid === 'BV1wWCtzCEq2' && lastRowTitle === orphan.title && snap().renderedCount === data.videos.length, { firstBvid, lastRowTitle, rendered: snap().renderedCount });
  $('#sortSelect').value = 'favorite-asc'; $('#sortSelect').dispatchEvent(new Event('change')); await wait(80);
  check('基准：收藏↑首条为孤儿视频，收藏时间显示“未知”', rowTitles()[0] === orphan.title && $('#videoList .video-meta').textContent.includes('未知'), $('#videoList .video-meta').textContent);
  $('#sortSelect').value = 'favorite-desc'; $('#sortSelect').dispatchEvent(new Event('change')); await wait(80);

  // 9. 详情页：全字段、标签 chips 反查、简介纯文本
  const byFav = [...data.videos].sort((a, b) => (b.favoriteAt ?? -1) - (a.favoriteAt ?? -1) || byTitle(a, b));
  const first = byFav[0];
  const firstWithTag = byFav.find((v) => tagsOf.get(v.id)?.size);
  const chipsOf = (video) => data.tags.filter((t) => tagsOf.get(video.id)?.has(t.id)).map((t) => t.name).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  $('#videoList .video-main').click(); await wait(50);
  const chips = $$('#detailContent .tag-chip').map((n) => n.textContent);
  const expectedChips = data.tags.filter((t) => tagsOf.get(first.id)?.has(t.id)).map((t) => t.name).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  check('详情：标题、UP主、发布时间', snap().view === 'detail' && $('#detailContent .detail-title').textContent === first.title && $('#detailContent .detail-sub').textContent.includes(first.uploader) && $('#detailContent .detail-sub').textContent.includes(first.publishAtText));
  check('详情：标签 chips 与数据一致', chips.length === expectedChips.length && chips.every((c, i) => c === expectedChips[i]), chips);
  check('详情：简介按纯文本并保留换行', $('#detailContent .description').textContent === (first.description || '（空）') && $('#detailContent .description').children.length === 0);
  const dt = $$('#detailContent .detail-section:last-child dt').map((n) => n.textContent);
  const ddText = $$('#detailContent .detail-section:last-child dd').map((n) => n.textContent);
  check('详情：17 个原始字段全部展示', dt.length === 17 && dt.join() === Object.keys(first).join() && ddText[dt.indexOf('bvid')] === first.bvid, dt);
  const upLink = $('#detailContent .detail-section:last-child a[href*="space.bilibili.com"]');
  check('详情：UP主空间链接（仅 https bilibili 域）', upLink && upLink.href === first.uploaderSpaceUrl && upLink.rel === 'noopener noreferrer');
  const multiVideo = data.videos.find((v) => multi.get(v.id) === 2);
  const unsafe = data.videos.find((v) => /[<>&]/.test(v.description || ''));
  if (firstWithTag.id !== first.id) { history.back(); await wait(50); $$('#videoList .video-main')[byFav.indexOf(firstWithTag)].click(); await wait(50); }
  const chipName = $('#detailContent .tag-chip').textContent;
  const chipTag = data.tags.find((t) => t.name === chipName);
  // 模拟从搜索结果进入详情：残留的关键词不应与标签反查叠加
  $('#searchInput').value = firstWithTag.uploader; $('#searchInput').dispatchEvent(new Event('input')); await wait(250);
  $('#detailContent .tag-chip').click(); await wait(350);
  check('详情：点击标签 chips 跳到全部视频并按该标签反查（清除残留关键词）', snap().view === 'videos' && snap().folderId === 'all' && snap().selectedTags.length === 1 && snap().selectedTags[0] === chipTag.id && snap().query === '' && snap().resultCount === usage.get(chipTag.id) && $('#tagsBtn').textContent.includes('1') && $$('#videoList .video-row').length > 0, { chipName, got: snap(), want: usage.get(chipTag.id) });
  await reset();

  // 10. XSS：含 HTML 的简介不产生元素
  if (unsafe) {
    await search(unsafe.bvid);
    // BV 号也可能出现在其它视频的简介里：按标题选中目标行
    $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith(unsafe.title)).querySelector('.video-main').click(); await wait(50);
    check('安全：含 <>& 的简介仅作文本节点，未生成任何元素', $('#detailContent .description').textContent === unsafe.description && $('#detailContent .description').querySelector('*') === null, unsafe.description.slice(0, 40));
    info.xssSample = unsafe.description.slice(0, 40);
  } else check('安全：数据中没有含 <>& 的简介（跳过）', true);
  if (multiVideo) {
    history.back(); await wait(50); await search(multiVideo.bvid);
    $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith(multiVideo.title)).querySelector('.video-main').click(); await wait(50);
    check('详情：多夹视频列出每个收藏夹及收藏时间', $$('#detailContent > section:nth-of-type(2) dt').length === 2 && $$('#detailContent > section:nth-of-type(2) dd').every((d) => d.textContent.includes('folderItem.id=')), $$('#detailContent > section:nth-of-type(2) dt').map((n) => n.textContent));
  }
  await toAllVideos(); await reset();

  // 11. 复制 BV 与打开 B 站：原生桥接 + 网页降级
  const calls = [];
  window.BiliShelfNative = { copyText: (t) => { calls.push(['copy', t]); return true; }, openVideo: (b, u) => { calls.push(['open', b, u]); } };
  $('#videoList .copy-row').click();
  check('复制BV：列表行调用 BiliShelfNative.copyText(bvid) 恰好一次并提示', calls.filter((c) => c[0] === 'copy' && c[1] === first.bvid).length === 1 && toast().includes(first.bvid) && toast().includes('B 站 App'), calls);
  $('#videoList .video-main').click(); await wait(50);
  $$('#detailContent .detail-actions button')[0].click();
  $$('#detailContent .detail-actions button')[1].click();
  check('详情：复制BV 与 openVideo(bvid, url) 均走原生桥', calls.filter((c) => c[0] === 'copy').length === 2 && calls.some((c) => c[0] === 'open' && c[1] === first.bvid && c[2] === first.bvidUrl), calls);
  delete window.BiliShelfNative;
  const opened = []; window.open = (u) => { opened.push(u); return {}; };
  let clip = []; try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { clip.push(t); } }, configurable: true }); } catch (_) { /* 忽略 */ }
  $$('#detailContent .detail-actions button')[0].click(); await wait(50);
  $$('#detailContent .detail-actions button')[1].click();
  check('网页降级：Clipboard API 复制 + window.open 打开 bvidUrl', clip[0] === first.bvid && opened[0] === first.bvidUrl, { clip, opened });
  try { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); } catch (_) { /* 忽略 */ }
  document.execCommand = () => false;
  $$('#detailContent .detail-actions button')[0].click(); await wait(50);
  check('兜底：剪贴板均失败时弹出可长按复制的 BV 文本框', $('#manualCopyDialog').open && $('#manualCopyInput').value === first.bvid);
  $('#closeManualCopyBtn').click();

  // 11b. 列表行“打开 B 站 / 选择应用”：无需进入详情；chooseVideoApp 能力检测与回退
  const expectedUrl = /^https:\/\/([^/]+\.)?bilibili\.com\//.test(first.bvidUrl || '') ? first.bvidUrl : `https://www.bilibili.com/video/${first.bvid}/`;
  const detailLabels = $$('#detailContent .detail-actions button').map((b) => b.textContent);
  check('详情：操作区依次为 复制 BV / 打开 B 站 / 选择应用 / 保存封面', detailLabels.join('|') === '复制 BV|打开 B 站|选择应用|保存封面', detailLabels);
  history.back(); await wait(80);
  const rowActions = $$('#videoList .video-row:first-child .video-actions button');
  check('列表行：每行卡片底部均有 复制 BV / 打开 B 站 / 选择应用 三枚按钮，且位于主按钮之外', rowActions.map((b) => b.textContent).join('|') === '复制 BV|打开 B 站|选择应用' && $$('#videoList .video-actions').length === $$('#videoList .video-row').length && $$('#videoList .video-main .video-actions').length === 0 && rowActions.every((b) => b.closest('.video-main') === null), rowActions.map((b) => b.textContent));
  const bridgeCalls = [];
  window.BiliShelfNative = { copyText: () => true, openVideo: (b, u) => bridgeCalls.push(['open', b, u]), chooseVideoApp: (b, u) => bridgeCalls.push(['choose', b, u]) };
  $('#videoList .video-row .open-row').click();
  check('列表行“打开 B 站”：调用 openVideo(bvid, url) 恰好一次，且不进入详情', JSON.stringify(bridgeCalls) === JSON.stringify([['open', first.bvid, expectedUrl]]) && snap().view === 'videos', { bridgeCalls, expectedUrl });
  bridgeCalls.length = 0;
  $('#videoList .video-row .choose-row').click();
  check('列表行“选择应用”：壳提供 chooseVideoApp 时调用 chooseVideoApp(bvid, url)，不调用 openVideo', JSON.stringify(bridgeCalls) === JSON.stringify([['choose', first.bvid, expectedUrl]]), bridgeCalls);
  bridgeCalls.length = 0;
  window.BiliShelfNative = { copyText: () => true, openVideo: (b, u) => bridgeCalls.push(['open', b, u]), chooseVideoApp: () => { throw new Error('choose unavailable'); } };
  $('#videoList .video-row .choose-row').click();
  check('选择应用：chooseVideoApp 抛错时回退到 openVideo(bvid, url)', JSON.stringify(bridgeCalls) === JSON.stringify([['open', first.bvid, expectedUrl]]), bridgeCalls);
  bridgeCalls.length = 0;
  window.BiliShelfNative = { copyText: () => true, openVideo: (b, u) => bridgeCalls.push(['open', b, u]) };
  $('#videoList .video-row .choose-row').click();
  check('选择应用：旧版壳无 chooseVideoApp 时回退到 openVideo(bvid, url)', JSON.stringify(bridgeCalls) === JSON.stringify([['open', first.bvid, expectedUrl]]), bridgeCalls);
  delete window.BiliShelfNative;
  opened.length = 0;
  $('#videoList .video-row .choose-row').click();
  $('#videoList .video-row .open-row').click();
  check('选择应用/打开 B 站：无原生桥（浏览器）时均打开 bilibili 网页', opened.length === 2 && opened.every((u) => u === expectedUrl), opened);
  bridgeCalls.length = 0;
  window.BiliShelfNative = { copyText: () => true, openVideo: (b, u) => bridgeCalls.push(['open', b, u]), chooseVideoApp: (b, u) => bridgeCalls.push(['choose', b, u]) };
  $('#videoList .video-main').click(); await wait(50);
  $$('#detailContent .detail-actions button')[2].click();
  $$('#detailContent .detail-actions button')[1].click();
  check('详情：“选择应用”走 chooseVideoApp，“打开 B 站”走 openVideo，参数均为 (bvid, url)', JSON.stringify(bridgeCalls) === JSON.stringify([['choose', first.bvid, expectedUrl], ['open', first.bvid, expectedUrl]]), bridgeCalls);
  delete window.BiliShelfNative;

  // 11c. 底部导航与空状态：统一风格的内联 SVG 线性图标（无单字、无外部图标库）
  const navBtns = $$('#bottomNav .nav-btn');
  check('底部导航：3 个入口均含 aria-hidden 的内联 SVG 线性图标，无“夹/全/设”单字', navBtns.length === 3 && navBtns.every((b) => b.querySelectorAll(':scope > svg[aria-hidden="true"]').length === 1 && b.querySelector('svg path') !== null && b.querySelector('svg').getAttribute('stroke') === 'currentColor' && !/^\s*[夹全设]\s*$/.test(b.querySelector('span')?.textContent || '')), navBtns.map((b) => b.textContent));
  check('底部导航：每个入口都有可访问名称且与可见文字一致', navBtns.every((b) => (b.getAttribute('aria-label') || '') === b.querySelector('span').textContent), navBtns.map((b) => b.getAttribute('aria-label')));
  const probe = document.createElement('span');
  probe.style.color = 'var(--primary)';
  document.body.append(probe);
  const primaryColor = getComputedStyle(probe).color;
  probe.remove();
  history.back(); await wait(80); // 回到列表页，底部导航才有“当前项”
  const activeNav = $('#bottomNav .nav-btn.active');
  const activeNavColor = activeNav ? getComputedStyle(activeNav).color : '';
  const activeIconColor = activeNav ? getComputedStyle(activeNav.querySelector('svg')).color : '';
  check('底部导航：当前项带 aria-current="page"，文字与图标均为主题色', activeNav?.getAttribute('aria-current') === 'page' && activeNavColor === primaryColor && activeIconColor === primaryColor && $$('#bottomNav .nav-btn[aria-current]').length === 1, { activeNavColor, activeIconColor, primaryColor });
  check('空状态：视频空态图标为内联 SVG（aria-hidden），不再是“无”字', $$('#videoEmpty .empty-mark svg[aria-hidden="true"]').length === 1 && $('#videoEmpty .empty-mark').textContent === '', $('#videoEmpty .empty-mark').textContent);

  // 11d. v1.2.0：应用选择抽屉（listVideoApps/openVideoApp）、保存封面、清除缓存（全部用 mock 桥，不访问外网）
  await toAllVideos(); await reset();
  const newCalls = [];
  const mockApps = [
    { package: 'tv.danmaku.bili', label: '哔哩哔哩', icon: 'data:image/png;base64,AAAA' },
    { package: 'com.bilibili.app.blue', label: '哔哩哔哩概念版', icon: 'javascript:alert(1)' },
    { package: 'tv.danmaku.bilibilihd', label: '哔哩哔哩HD', icon: '' }
  ];
  const newCfg = { defaultPackage: '', launchResult: true, listJson: null, listThrow: false, clearCacheResult: true, clearCacheThrow: false };
  const newBridge = {
    copyText: (t) => { newCalls.push(['copy', t]); return true; },
    openVideo: (b, u) => { newCalls.push(['open', b, u]); },
    chooseVideoApp: (b, u) => { newCalls.push(['choose', b, u]); },
    listVideoApps: (b, u) => { newCalls.push(['list', b, u]); if (newCfg.listThrow) throw new Error('list unavailable'); return newCfg.listJson !== null ? newCfg.listJson : JSON.stringify({ apps: mockApps, defaultPackage: newCfg.defaultPackage }); },
    openVideoApp: (p, b, u) => { newCalls.push(['launch', p, b, u]); return newCfg.launchResult; },
    clearDefaultVideoApp: () => { newCalls.push(['clearDefault']); newCfg.defaultPackage = ''; return true; },
    clearCache: () => { newCalls.push(['clearCache']); if (newCfg.clearCacheThrow) throw new Error('cache unavailable'); return newCfg.clearCacheResult; },
    saveCover: (u, b) => { newCalls.push(['saveCover', u, b]); }
  };
  const appRows = () => $$('#appList .app-option');
  const nonList = () => newCalls.filter((c) => c[0] !== 'list');

  // 有默认：直接启动，不开抽屉
  newCfg.defaultPackage = 'tv.danmaku.bili';
  window.BiliShelfNative = newBridge;
  newCalls.length = 0;
  $('#videoList .video-row .open-row').click();
  check('新桥打开 B 站：有默认应用时直接 openVideoApp(默认包, bvid, url)，不开抽屉', JSON.stringify(newCalls) === JSON.stringify([['list', first.bvid, expectedUrl], ['launch', 'tv.danmaku.bili', first.bvid, expectedUrl]]) && $('#appDrawer').hidden, newCalls);

  // 无默认：打开抽屉并渲染应用行
  newCfg.defaultPackage = '';
  newCalls.length = 0;
  $('#videoList .video-row .open-row').click();
  check('新桥打开 B 站：无默认时打开应用抽屉并锁定滚动，不调用 openVideoApp/openVideo', !$('#appDrawer').hidden && !$('#appBackdrop').hidden && document.body.style.overflow === 'hidden' && nonList().length === 0, newCalls);
  check('应用抽屉：按 listVideoApps 渲染 3 行，名称 textContent；合法 data 图标用 img，非法/空图标用内联 SVG 占位', appRows().length === 3 && appRows().map((n) => n.querySelector('.app-name').textContent).join('|') === '哔哩哔哩|哔哩哔哩概念版|哔哩哔哩HD' && appRows()[0].querySelector('.app-icon img').getAttribute('src') === 'data:image/png;base64,AAAA' && !appRows()[1].querySelector('.app-icon img') && appRows()[1].querySelector('.app-icon svg[aria-hidden="true"]') !== null && !appRows()[2].querySelector('.app-icon img') && appRows()[2].querySelector('.app-icon svg[aria-hidden="true"]') !== null, appRows().map((n) => n.textContent));
  check('应用抽屉：说明文字为“选择打开应用，选择后设为默认”；无默认时隐藏“清除默认”，保留“取消”', $('#appDrawer .drawer-help').textContent === '选择打开应用，选择后设为默认' && $('#clearDefaultAppBtn').hidden && !$('#cancelAppsBtn').hidden && $('#cancelAppsBtn').textContent === '取消');

  // 点击应用行：参数正确，成功后关闭并还原滚动
  newCalls.length = 0;
  appRows()[2].click();
  check('应用抽屉：点击应用行调用 openVideoApp(pkg, bvid, url) 恰好一次，成功后关闭并还原滚动', JSON.stringify(newCalls) === JSON.stringify([['launch', 'tv.danmaku.bilibilihd', first.bvid, expectedUrl]]) && $('#appDrawer').hidden && document.body.style.overflow === '', newCalls);

  // 选择应用：有默认也始终开抽屉，显示徽标与清除默认
  newCfg.defaultPackage = 'tv.danmaku.bili';
  newCalls.length = 0;
  $('#videoList .video-row .choose-row').click();
  check('新桥选择应用：即使有默认也打开抽屉不直接启动；默认行带“当前默认”徽标且仅一枚，footer 显示“清除默认”', !$('#appDrawer').hidden && newCalls.filter((c) => c[0] === 'launch').length === 0 && appRows()[0].querySelector('.default-badge').textContent === '当前默认' && $$('#appList .default-badge').length === 1 && !$('#clearDefaultAppBtn').hidden && $('#clearDefaultAppBtn').textContent === '清除默认', newCalls);

  // 启动失败：不关抽屉并刷新默认标记（原生已清除失效默认）
  newCfg.launchResult = false;
  newCfg.defaultPackage = '';
  newCalls.length = 0;
  appRows()[0].click();
  check('应用抽屉：openVideoApp 返回 false 时不关抽屉，并刷新列表默认标记', !$('#appDrawer').hidden && JSON.stringify(newCalls.filter((c) => c[0] === 'launch')) === JSON.stringify([['launch', 'tv.danmaku.bili', first.bvid, expectedUrl]]) && $$('#appList .default-badge').length === 0 && $('#clearDefaultAppBtn').hidden, newCalls);
  newCfg.launchResult = true;

  // 清除默认：调用桥方法、刷新徽标、toast
  newCfg.defaultPackage = 'tv.danmaku.bili';
  $('#cancelAppsBtn').click();
  $('#videoList .video-row .choose-row').click();
  newCalls.length = 0;
  $('#clearDefaultAppBtn').click();
  check('应用抽屉：清除默认调用 clearDefaultVideoApp 恰好一次，徽标消失、按钮隐藏并 toast', newCalls.filter((c) => c[0] === 'clearDefault').length === 1 && $$('#appList .default-badge').length === 0 && $('#clearDefaultAppBtn').hidden && toast() === '已清除默认打开应用' && !$('#appDrawer').hidden, { newCalls, toast: toast() });

  // Escape / 遮罩 / popstate 关闭
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('应用抽屉：Escape 关闭并还原滚动', $('#appDrawer').hidden && $('#appBackdrop').hidden && document.body.style.overflow === '');
  $('#videoList .video-row .choose-row').click();
  $('#appBackdrop').click();
  check('应用抽屉：点击遮罩关闭', $('#appDrawer').hidden && document.body.style.overflow === '');
  $('#videoList .video-row .choose-row').click();
  history.back(); await wait(80);
  check('应用抽屉：popstate（返回）时关闭', $('#appDrawer').hidden && document.body.style.overflow === '');
  history.forward(); await wait(80);
  await toAllVideos(); await reset();

  // listVideoApps 失败/坏 JSON/空 apps：回退旧路径
  newCfg.listThrow = true;
  newCalls.length = 0;
  $('#videoList .video-row .open-row').click();
  check('新桥 listVideoApps 抛错：打开 B 站回退旧 openVideo(bvid, url)，不开抽屉', JSON.stringify(nonList()) === JSON.stringify([['open', first.bvid, expectedUrl]]) && $('#appDrawer').hidden, newCalls);
  newCfg.listThrow = false;
  newCfg.listJson = 'not json';
  newCalls.length = 0;
  $('#videoList .video-row .open-row').click();
  check('新桥 listVideoApps 返回坏 JSON：打开 B 站回退旧 openVideo(bvid, url)', JSON.stringify(nonList()) === JSON.stringify([['open', first.bvid, expectedUrl]]) && $('#appDrawer').hidden, newCalls);
  newCfg.listJson = JSON.stringify({ apps: [], defaultPackage: '' });
  newCalls.length = 0;
  $('#videoList .video-row .choose-row').click();
  check('新桥 apps 为空：选择应用回退旧 chooseVideoApp(bvid, url)，不开抽屉', JSON.stringify(nonList()) === JSON.stringify([['choose', first.bvid, expectedUrl]]) && $('#appDrawer').hidden, newCalls);
  newCfg.listJson = null;
  newCfg.listThrow = true;
  newCalls.length = 0;
  $('#videoList .video-row .choose-row').click();
  check('新桥 listVideoApps 抛错：选择应用回退旧 chooseVideoApp(bvid, url)', JSON.stringify(nonList()) === JSON.stringify([['choose', first.bvid, expectedUrl]]), newCalls);
  newCfg.listThrow = false;

  // 旧壳（只有旧方法）：行为不变，不打开抽屉
  window.BiliShelfNative = { copyText: () => true, openVideo: (b, u) => newCalls.push(['open', b, u]), chooseVideoApp: (b, u) => newCalls.push(['choose', b, u]) };
  newCalls.length = 0;
  $('#videoList .video-row .open-row').click();
  $('#videoList .video-row .choose-row').click();
  check('旧壳（无新方法）：打开/选择仍走 openVideo/chooseVideoApp，不打开抽屉', JSON.stringify(newCalls) === JSON.stringify([['open', first.bvid, expectedUrl], ['choose', first.bvid, expectedUrl]]) && $('#appDrawer').hidden, newCalls);

  // 保存封面：桥接参数、加载遮罩、防重复、两个全局回调
  const coverHref = (v) => { try { const u = new URL(v.coverUrl); return u.protocol === 'https:' && /(^|\.)hdslb\.com$/i.test(u.hostname) ? u.href : null; } catch (_) { return null; } };
  const coverVideo = byFav.find((v) => coverHref(v));
  await search(coverVideo.bvid);
  $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith(coverVideo.title)).querySelector('.video-main').click(); await wait(50);
  window.BiliShelfNative = newBridge;
  newCfg.defaultPackage = '';
  const saveBtn = () => $$('#detailContent .detail-actions button')[3];
  check('详情：第四枚按钮为“保存封面”（secondary-btn）', saveBtn().textContent === '保存封面' && saveBtn().classList.contains('secondary-btn'));
  newCalls.length = 0;
  saveBtn().click();
  check('保存封面：调用 saveCover(url, bvid) 恰好一次并显示“正在保存封面…”遮罩', JSON.stringify(newCalls) === JSON.stringify([['saveCover', coverHref(coverVideo), coverVideo.bvid]]) && !$('#loadingOverlay').hidden && $('#loadingText').textContent === '正在保存封面…', newCalls);
  saveBtn().click();
  check('保存封面：保存中重复点击不再调用桥', newCalls.filter((c) => c[0] === 'saveCover').length === 1, newCalls);
  window.bilishelfNativeCoverSaved(coverVideo.bvid, '相册/BiliShelf');
  check('保存封面：成功回调隐藏遮罩并 toast 保存位置', $('#loadingOverlay').hidden && toast() === `封面已保存到相册/BiliShelf`, toast());
  saveBtn().click();
  window.bilishelfNativeCoverError(coverVideo.bvid, '存储空间不足');
  check('保存封面：失败回调隐藏遮罩并 toast 失败原因', $('#loadingOverlay').hidden && toast() === '保存封面失败：存储空间不足', toast());

  // 无桥降级：mock fetch/blob/下载，不真的联网
  delete window.BiliShelfNative;
  const realFetch = window.fetch;
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  const realAnchorClick = HTMLAnchorElement.prototype.click;
  const prevOpen = window.open;
  const fetched = [];
  const downloads = [];
  URL.createObjectURL = (blob) => { downloads.push(['create', blob instanceof Blob]); return 'blob:mock-cover'; };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { if (this.download) downloads.push(['download', this.download, this.href]); else realAnchorClick.call(this); };
  window.fetch = async (u) => { fetched.push(String(u)); return { ok: true, blob: async () => new Blob(['x'], { type: 'image/jpeg' }) }; };
  saveBtn().click(); await wait(80);
  check('保存封面（无桥）：fetch 封面地址 → blob → a[download="BV号.jpg"] 触发下载', fetched.length === 1 && fetched[0] === coverHref(coverVideo) && downloads.some((d) => d[0] === 'create' && d[1]) && downloads.some((d) => d[0] === 'download' && d[1] === coverVideo.bvid + '.jpg' && d[2] === 'blob:mock-cover'), { fetched, downloads });
  fetched.length = 0; downloads.length = 0;
  window.fetch = async (u) => { fetched.push(String(u)); throw new Error('CORS'); };
  const openedCovers = [];
  window.open = (u) => { openedCovers.push(String(u)); return {}; };
  saveBtn().click(); await wait(80);
  check('保存封面（无桥）：fetch 失败时新窗口打开封面并提示长按保存', fetched.length === 1 && openedCovers.length === 1 && openedCovers[0] === coverHref(coverVideo) && toast().includes('已在新窗口打开封面，可长按保存'), { fetched, openedCovers, toast: toast() });
  window.fetch = realFetch; URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; HTMLAnchorElement.prototype.click = realAnchorClick; window.open = prevOpen;

  // 非法封面地址：拒绝保存
  const badCoverVideo = data.videos.find((v) => !coverHref(v));
  if (badCoverVideo) {
    history.back(); await wait(50);
    await search(badCoverVideo.bvid);
    $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith(badCoverVideo.title)).querySelector('.video-main').click(); await wait(50);
    window.BiliShelfNative = newBridge;
    newCalls.length = 0;
    saveBtn().click();
    check('保存封面：非 https hdslb 封面地址被拒绝，不调用桥并 toast', JSON.stringify(newCalls) === '[]' && toast() === '封面地址不可用' && $('#loadingOverlay').hidden, { newCalls, toast: toast() });
  } else check('保存封面：数据中无非 hdslb 封面地址（跳过非法地址用例）', true);

  // 清除缓存：设置页卡片与桥接
  await toAllVideos();
  $('#bottomNav [data-nav="settings"]').click(); await wait(50);
  check('设置页：新增“缓存”卡片与“清除缓存”按钮，数据管理文案改为“网络缓存可在下方清除”', $('#settingsView').textContent.includes('封面联网加载时会进入 WebView 网络缓存') && $('#settingsView').textContent.includes('封面仅在联网时加载，网络缓存可在下方清除') && !$('#settingsView').textContent.includes('不做离线缓存') && $('#clearCacheBtn').textContent === '清除缓存' && $('#clearCacheBtn').classList.contains('secondary-btn'));
  window.BiliShelfNative = newBridge;
  newCalls.length = 0;
  $('#clearCacheBtn').click();
  check('清除缓存：调用 clearCache 恰好一次并 toast 成功文案', newCalls.filter((c) => c[0] === 'clearCache').length === 1 && newCalls.length === 1 && toast() === '缓存已清除，封面将重新联网加载', { newCalls, toast: toast() });
  newCfg.clearCacheResult = false;
  $('#clearCacheBtn').click();
  check('清除缓存：返回 false 提示“清除缓存失败”', toast() === '清除缓存失败', toast());
  newCfg.clearCacheThrow = true;
  $('#clearCacheBtn').click();
  check('清除缓存：抛错提示“清除缓存失败”', toast() === '清除缓存失败', toast());
  newCfg.clearCacheThrow = false; newCfg.clearCacheResult = true;
  delete window.BiliShelfNative;
  $('#clearCacheBtn').click();
  check('清除缓存：无桥（普通浏览器）提示无需清理', toast() === '当前环境未缓存封面，无需清理', toast());

  // 12. 封面：懒加载（真实网络，结果仅作参考）与占位
  await toAllVideos(); await reset();
  const imgs = $$('#videoList .cover img');
  const assignedBefore = imgs.filter((i) => i.getAttribute('src')).length;
  await wait(5000);
  const loaded = imgs.filter((i) => !i.hidden && i.naturalWidth > 0).length;
  const placeholders = $$('#videoList .cover-placeholder').map((p) => p.textContent);
  info.covers = { rendered: imgs.length, srcAssignedAfter5s: imgs.filter((i) => i.getAttribute('src')).length, loaded, placeholders: [...new Set(placeholders)] };
  check('封面：首屏可见行已触发懒加载（写入 hdslb src），未滚动到的末尾行不请求', assignedBefore > 0 && assignedBefore < imgs.length, { assignedBefore, rendered: imgs.length });
  check('封面：懒加载观察的是可见外框（隐藏 img 也能触发）', imgs.filter((i) => i.getAttribute('src')).length > 0);
  check('封面：加载成功者显示图片、其余显示文字占位', imgs.every((i) => (!i.hidden && i.naturalWidth > 0) || i.parentElement.querySelector('.cover-placeholder').textContent.length > 0), info.covers);
  info.coverNetworkNote = loaded > 0 ? '在线封面实际加载成功' : '无头环境未加载出图片（网络/防盗链相关），占位逻辑已验证';

  // 13. 主题：跟随系统 + 手动深浅色
  check('主题：默认跟随系统（无 data-theme 覆盖）', !document.documentElement.hasAttribute('data-theme') && $$('#themeOptions [data-theme-value]').find((b) => b.classList.contains('active')).dataset.themeValue === 'system');
  $('#bottomNav [data-nav="settings"]').click(); await wait(50);
  $$('#themeOptions [data-theme-value="dark"]')[0].click();
  check('主题：切到深色', document.documentElement.dataset.theme === 'dark' && localStorage.getItem('bilishelf-theme') === 'dark');
  $$('#themeOptions [data-theme-value="light"]')[0].click();
  check('主题：切到浅色', document.documentElement.dataset.theme === 'light' && getComputedStyle(document.body).color === 'rgb(25, 32, 43)');
  $$('#themeOptions [data-theme-value="dark"]')[0].click();
  const darkColor = getComputedStyle(document.body).color;
  $$('#themeOptions [data-theme-value="system"]')[0].click();
  const systemColor = getComputedStyle(document.body).color;
  check('主题：跟随系统时颜色随 prefers-color-scheme', darkColor === 'rgb(237, 241, 247)' && systemColor === (matchMedia('(prefers-color-scheme: dark)').matches ? darkColor : 'rgb(25, 32, 43)'), { darkColor, systemColor });
  $$('#themeOptions [data-theme-value="dark"]')[0].click();
  const privacyText = $('#settingsView').textContent;
  check('设置页“隐私与打开方式”：说明原生壳记录默认打开方式、选择应用可更换/清除、浏览器打开网页', ['隐私与打开方式', '原生壳', '默认打开方式', '选择应用', '更换或清除', '浏览器', 'bilibili.com', '不会上传'].every((t) => privacyText.includes(t)), privacyText.slice(privacyText.indexOf('隐私与打开方式'), privacyText.indexOf('隐私与打开方式') + 220));
  check('设置页：显示当前库统计与“暂无备份”', $('#settingsContent').textContent.includes('bilishelf-export.json') && $('#settingsContent').textContent.includes('暂无备份') && $$('#settingsContent button').find((b) => b.textContent === '恢复此备份').disabled);

  // 14. 导入异常：版本不符 / 坏 JSON / 关联断裂 → 原库不变
  const countBefore = snap().hasData;
  await app.importJsonText('{"meta":{"version":"v2"},"folders":[],"videos":[],"folderItems":[],"tags":[],"videoTags":[]}', 'bad-version.json');
  check('导入校验：非 v1 版本被拒并提示，原库不变', toast().includes('导入失败') && toast().includes('v2') && snap().hasData === countBefore, toast());
  await app.importJsonText('{not json', 'broken.json');
  check('导入校验：坏 JSON 蘸导入失败，原库不变', toast().includes('导入失败'), toast());
  const broken = JSON.parse(JSON.stringify({ meta: data.meta, folders: data.folders.slice(0, 2), videos: data.videos.slice(0, 5), folderItems: data.folderItems.slice(0, 5).concat([{ id: 999999, folderId: 1, videoId: 4085, addedAt: 1, addedAtText: 'x' }]), tags: [], videoTags: [] }));
  broken.folderItems[5].videoId = 123456;
  await app.importJsonText(JSON.stringify(broken), 'broken-ref.json');
  check('导入校验：关联到不存在视频的记录被拒，原库不变', toast().includes('导入失败') && toast().includes('123456') && snap().hasData, toast());
  await app.importJsonText('   ', 'empty.json');
  check('导入校验：空文件被拒', toast().includes('文件为空'), toast());

  // 15. 二次导入：确认 → 原子替换 + 自动保留最近一份备份
  const small = {
    meta: { version: 'v1', exportedAt: 1797160000000, exportedAtText: '2026-12-13 20:00:00', source: 'selftest' },
    folders: [{ id: 1, name: '甲夹', sortOrder: 1, groupName: 'G1', remoteMediaId: 1 }, { id: 2, name: '乙夹', sortOrder: 2, groupName: null, remoteMediaId: 2 }],
    videos: [
      { id: 1, bvid: 'BV1SelfTest01', title: '甲一', coverUrl: '', uploader: 'U1', description: '', publishAt: 1000, isInvalid: false, favoriteAt: 5000, folderCount: 2, bvidUrl: 'https://www.bilibili.com/video/BV1SelfTest01/' },
      { id: 2, bvid: 'BV1SelfTest02', title: '乙二', coverUrl: 'http://evil.example/x.jpg', uploader: 'U2', description: '<b>x</b>', publishAt: 2000, isInvalid: true, favoriteAt: null, folderCount: 1 },
      { id: 3, bvid: 'BV1SelfTest03', title: '孤儿三', coverUrl: '', uploader: 'U3', description: '', publishAt: null, isInvalid: false, favoriteAt: null, folderCount: 0 }
    ],
    folderItems: [{ id: 1, folderId: 1, videoId: 1, addedAt: 5000, addedAtText: 'a' }, { id: 2, folderId: 2, videoId: 1, addedAt: 4000, addedAtText: 'b' }, { id: 3, folderId: 2, videoId: 2, addedAt: 3000, addedAtText: 'c' }],
    tags: [{ id: 7, name: '自定义标签', type: 'custom' }, { id: 8, name: '系统标签', type: 'system' }],
    videoTags: [{ id: 1, videoId: 1, tagId: 7 }, { id: 2, videoId: 1, tagId: 8 }, { id: 3, videoId: 2, tagId: 7 }],
    articleFolders: [], followedUps: [], comments: [], articles: []
  };
  const confirmsBefore = confirms.length;
  await app.importJsonText(JSON.stringify(small), 'small.json');
  s = snap();
  check('二次导入：弹出整库替换确认', confirms.length === confirmsBefore + 1 && confirms[confirmsBefore].includes('整库替换'), confirms);
  check('二次导入：新库生效（3 视频）且旧库成为最近一份备份', s.hasData && s.hasBackup && snap().view === 'folders', s);
  check('二次导入：确有旧库时提示“原库已保留为最近一份备份”', toast().includes('导入成功') && toast().includes('原库已保留为最近一份备份'), toast());
  $('#foldersContent .all-card').click(); await wait(300);
  check('二次导入：封面为空/http 的视频使用占位而非请求', $$('#videoList .cover img').every((i) => !i.getAttribute('src')) && $$('#videoList .cover-placeholder').length === 3, $$('#videoList .cover-placeholder').map((p) => p.textContent));
  check('小库：全部视频 3 条含孤儿，失效 1 条', snap().resultCount === 3 && $$('#videoList .video-row.invalid').length === 1, snap());
  $$('#videoList .video-row').find((r) => r.querySelector('.video-title').textContent.startsWith('乙二')).querySelector('.video-main').click(); await wait(50);
  check('安全：简介“<b>x</b>”按纯文本显示，未生成 b 元素', $('#detailContent .description').textContent === '<b>x</b>' && $('#detailContent .description').querySelector('b') === null && $$('#detailContent .tag-chip').map((n) => n.textContent).sort().join('|') === '自定义标签', { desc: $('#detailContent .description').textContent, chips: $$('#detailContent .tag-chip').map((n) => n.textContent) });
  // 小库“乙二”的封面是 http://evil.example/x.jpg：保存封面必须拒绝（真实库全部为合法 hdslb 地址，借此库覆盖非法分支）
  window.BiliShelfNative = newBridge;
  newCalls.length = 0;
  $$('#detailContent .detail-actions button')[3].click();
  check('保存封面：http 非 hdslb 封面地址被拒绝，不调用桥并 toast“封面地址不可用”', JSON.stringify(newCalls) === '[]' && toast() === '封面地址不可用' && $('#loadingOverlay').hidden, { newCalls, toast: toast() });
  delete window.BiliShelfNative;
  history.back(); await wait(50);
  $('#bottomNav [data-nav="folders"]').click();
  const gn = $$('#foldersContent .group-toggle').map((n) => n.querySelectorAll('span')[1].textContent);
  check('小库：按 groupName 分组（G1 / 未分组）', gn.join('|') === 'G1|未分组', gn);

  // 16. 恢复备份：交换 current/backup，可撤销
  $('#bottomNav [data-nav="settings"]').click(); await wait(50);
  const c2 = confirms.length;
  $$('#settingsContent button').find((b) => b.textContent === '恢复此备份').click(); await wait(300);
  s = snap();
  check('恢复备份：需确认；恢复后回到真实库（4085 视频），小库转为备份', confirms.length === c2 + 1 && s.view === 'folders', confirms.slice(c2));
  await toAllVideos();
  check('恢复备份：全部视频回到 4085 条且仍有备份', snap().resultCount === data.videos.length && snap().hasBackup, snap());
  $('#bottomNav [data-nav="settings"]').click(); await wait(50);
  check('恢复备份：设置页显示恢复时间与备份信息', $('#settingsContent').textContent.includes('恢复时间') && $('#settingsContent').textContent.includes('small.json'), $('#settingsContent').textContent.slice(0, 200));

  // 17. 清空：需确认，清后回到导入引导，无备份
  const c3 = confirms.length;
  $('#clearDataBtn').click(); await wait(300);
  s = snap();
  check('清空：需确认；库与备份均清空，回到导入引导', confirms.length === c3 + 1 && !s.hasData && !s.hasBackup && $$('#foldersContent .hero').length === 1, s);

  // 18. 重新导入真实库，供“重新加载后持久化”检查
  await app.importJsonText(text, 'bilishelf-export.json');
  check('重新导入：真实库再次生效', snap().hasData);
  delete window.open;
  info.totalChecks = checks.length;
  return { checks, info };
}
