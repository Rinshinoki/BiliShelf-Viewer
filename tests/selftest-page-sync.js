// v1.4.0 同步韧性自测（由 viewer-selftest.mjs 注入，在真实查看器页面内执行）。
// 覆盖：单页增量合并（保留 custom 标签/备份一次/ack 门控/folderComplete 裁剪）、
// 风控暂停仅手动续、断点横幅继续/放弃、暂停/停止、同步中不锁 UI（浏览/打标签/导出/富化）、
// 整库替换作废旧页代际守卫。期望值独立推算，持久化经直接读 IndexedDB 核对。
async function runSyncTest() {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const app = window.BiliShelfApp;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  window.confirm = () => true;

  const readKey = (key) => new Promise((resolve, reject) => {
    const req = indexedDB.open('BiliShelfViewer', 1);
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('kv', 'readonly');
        const get = tx.objectStore('kv').get(key);
        get.onsuccess = () => { resolve(get.result || null); db.close(); };
        get.onerror = () => { reject(get.error); db.close(); };
      } catch (e) { reject(e); db.close(); }
    };
    req.onerror = () => reject(req.error);
  });
  const readCurrent = () => readKey('current');
  const readBackup = () => readKey('backup');

  // ---- 夹具构造 ----
  const base = (over = {}) => Object.assign({
    meta: { version: 'v1', exportedAt: 1, exportedAtText: '1970-01-01 08:00:01', source: 'bilishelf-extension-local' },
    folders: [], videos: [], folderItems: [], tags: [], videoTags: [],
    articleFolders: [], followedUps: [], comments: [], articles: []
  }, over);
  const video = (id, bvid, title, extra = {}) => Object.assign({
    id, bvid, title, uploader: 'UP' + id, coverUrl: 'https://i0.hdslb.com/bfs/archive/' + id + '.jpg',
    description: '', uploaderSpaceUrl: '', bvidUrl: 'https://www.bilibili.com/video/' + bvid + '/',
    publishAt: null, publishAtText: '', favoriteAt: null, favoriteAtText: '', isInvalid: false,
    deletedAt: null, createdAt: 1, updatedAt: 1, folderCount: 0
  }, extra);
  // 远端单页视频对象（原生不下发 id/createdAt/folderCount，由网页落库时补齐）。
  const rv = (bvid, title, extra = {}) => Object.assign({
    bvid, title, uploader: 'UP-' + bvid, coverUrl: 'https://i0.hdslb.com/bfs/archive/' + bvid + '.jpg',
    description: '', uploaderSpaceUrl: '', bvidUrl: 'https://www.bilibili.com/video/' + bvid + '/',
    publishAt: null, publishAtText: '', favoriteAt: null, favoriteAtText: '', isInvalid: false,
    deletedAt: null, updatedAt: 99
  }, extra);
  const folder = (id, name, remoteMediaId, sortOrder) => ({
    id, name, description: '', remoteMediaId, sortOrder, deletedAt: null, createdAt: 1, updatedAt: 1, groupName: null
  });

  // 本地库：夹A(1001) 含 video1 与待裁剪 video3；本地独有夹(null) 含 video2；custom 标签与关联。
  const local = base({
    folders: [folder(1, '本地夹A', 1001, 1), folder(2, '本地独有夹', null, 2)],
    videos: [
      video(1, 'BV1aaaaaaaaa', '旧标题A', { folderCount: 1 }),
      video(2, 'BV1bbbbbbbbb', '本地独有视频', { folderCount: 1 }),
      video(3, 'BV1ccccccccc', '夹A待裁剪视频', { folderCount: 1 })
    ],
    folderItems: [
      { id: 1, folderId: 1, videoId: 1, addedAt: 1000, addedAtText: '' },
      { id: 2, folderId: 2, videoId: 2, addedAt: 2000, addedAtText: '' },
      { id: 3, folderId: 1, videoId: 3, addedAt: 3000, addedAtText: '' }
    ],
    tags: [
      { id: 1, name: '我的标签', type: 'custom', createdAt: 1 },
      { id: 2, name: '系统同名', type: 'custom', createdAt: 1 }
    ],
    videoTags: [
      { id: 1, videoId: 1, tagId: 1 },
      { id: 2, videoId: 2, tagId: 1 },
      { id: 3, videoId: 1, tagId: 2 }
    ]
  });

  // ---- UI：无桥降级（普通浏览器/旧壳）----
  delete window.BiliShelfNative;
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('UI：设置页存在同步卡片', Boolean($('#syncCard')));
  check('UI：无桥时扫码登录与同步按钮均禁用', $('#biliLoginBtn').disabled === true && $('#syncFavoritesBtn').disabled === true);
  check('UI：无桥时显示 APK 提示', $('#syncBridgeNote').hidden === false && $('#syncBridgeNote').textContent.includes('APK'));
  check('UI：内联进度/控制行/断点横幅元素存在', Boolean($('#syncLiveProgress')) && Boolean($('#syncControlRow')) && Boolean($('#syncCheckpointBanner')));
  check('UI：模态同步进度对话框已移除（不锁 UI）', $('#syncProgressDialog') === null);
  check('UI：扫码抽屉元素仍存在', Boolean($('#qrDrawer')) && Boolean($('#qrImage')));

  // ---- 回调守卫：未同步时回调安全忽略 ----
  let cbError = null;
  try {
    window.bilishelfQrReady('data:image/png;base64,AAAA');
    window.bilishelfQrStatus('waiting', 'x');
    window.bilishelfSyncProgress('{"phase":"running","message":"x"}');
    window.bilishelfSyncDone('{"ok":false,"error":"x"}');
  } catch (e) { cbError = String(e?.message || e); }
  check('回调守卫：抽屉关闭/未同步时回调均安全忽略', cbError === null && $('#qrImage').hidden === true, cbError);

  // ---- mock 桥 + 登录流程 ----
  const qrCalls = [];
  const syncCalls = [];
  const ackCalls = [];
  const failCalls = [];
  const mockLogin = { loggedIn: false, mid: 0, uname: '' };
  const mockSyncStatus = {
    phase: 'idle', running: false, paused: false, manualPaused: false,
    folderIndex: 0, folderTotal: 0, videosProcessed: 0, currentFolderTitle: '',
    nextRunAt: null, riskCount: 0, retryAttempt: 0, lastError: null,
    scopeMediaIds: [], sessionId: null, checkpointExists: false
  };
  window.BiliShelfNative = {
    biliLoginStatus: () => JSON.stringify(mockLogin),
    biliQrLoginStart: () => { qrCalls.push('start'); },
    biliQrLoginCancel: () => { qrCalls.push('cancel'); },
    biliLogout: () => { mockLogin.loggedIn = false; mockLogin.mid = 0; mockLogin.uname = ''; return true; },
    syncFavorites: () => { syncCalls.push('favorites'); Object.assign(mockSyncStatus, { phase: 'running', running: true, paused: false, manualPaused: false, checkpointExists: true, sessionId: 'sess-1', folderTotal: 2 }); },
    syncResume: () => { syncCalls.push('resume'); Object.assign(mockSyncStatus, { phase: 'running', running: true, paused: false, manualPaused: false, nextRunAt: null, checkpointExists: true }); },
    syncPause: () => { syncCalls.push('pause'); Object.assign(mockSyncStatus, { phase: 'paused', running: true, paused: true, manualPaused: true, nextRunAt: null }); },
    syncStop: () => { syncCalls.push('stop'); Object.assign(mockSyncStatus, { phase: 'stopped', running: false, paused: false, manualPaused: false, checkpointExists: true }); },
    syncCancel: () => { syncCalls.push('cancel'); Object.assign(mockSyncStatus, { phase: 'idle', running: false, paused: false, manualPaused: false, checkpointExists: false, sessionId: null }); },
    syncStatus: () => JSON.stringify(mockSyncStatus),
    syncPageAck: (json) => { ackCalls.push(JSON.parse(json)); },
    syncPageFail: (json) => { failCalls.push(JSON.parse(json)); },
    tagsEnrichStart: () => {}, tagsEnrichPause: () => {}, tagsEnrichResume: () => {}, tagsEnrichStop: () => {},
    tagsEnrichStatus: () => JSON.stringify({ phase: 'idle', running: false, paused: false, processed: 0, total: 0, succeeded: 0, empty: 0, failed: 0, tagsBound: 0, totalMissing: 0, nextRunAt: 0, retryAttempt: 0, riskCount: 0, lastError: '', batchSize: 5, intervalSeconds: 20 })
  };
  // 状态注入助手：更新 mock 状态 → 经真实回调渲染进度 → 重渲染设置页卡片 → 等待轮询对齐。
  const applyStatus = async (over) => {
    Object.assign(mockSyncStatus, over);
    window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus));
    $('#bottomNav [data-nav="settings"]').click();
    await wait(1200);
  };

  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('mock桥：有桥时扫码登录可用、同步因未登录禁用', $('#biliLoginBtn').disabled === false && $('#syncFavoritesBtn').disabled === true && $('#syncBridgeNote').hidden === true);
  $('#biliLoginBtn').click(); await wait(80);
  check('mock桥：点击扫码登录打开抽屉并调用原生 start', $('#qrDrawer').hidden === false && qrCalls.includes('start'), qrCalls);
  window.bilishelfQrReady('javascript:alert(1)');
  check('安全：非法二维码 URL 被拒绝', $('#qrImage').hidden === true && !$('#qrImage').getAttribute('src') && $('#qrStatusLine').textContent.includes('无效'), $('#qrStatusLine').textContent);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  window.bilishelfQrReady(png);
  check('安全：合法 PNG data URL 写入 img.src', $('#qrImage').hidden === false && $('#qrImage').getAttribute('src') === png);
  mockLogin.loggedIn = true; mockLogin.mid = 123; mockLogin.uname = '测试用户';
  window.bilishelfQrStatus('success', '登录成功'); await wait(100);
  check('mock桥：扫码成功关闭抽屉并刷新为已登录、同步可用', $('#qrDrawer').hidden === true && $('#syncLoginInfo').textContent.includes('测试用户') && $('#syncFavoritesBtn').disabled === false, $('#syncLoginInfo').textContent);
  check('旧壳：无 biliListFolders 时提示退回全量同步', $('#syncScopeLegacyNote').hidden === false && $('#syncScopeLegacyNote').textContent.includes('将同步全部收藏夹'));

  // ---- 单页增量合并：播种本地库 → 开始同步 → 页1 → 页2(夹完成) ----
  await app.importJsonText(JSON.stringify(local), 'sync-local.json'); await wait(200);
  const preSync = clone((await readCurrent()).data);
  check('播种：本地库导入成功（3 视频/2 夹/2 custom 标签）', app.getSnapshot().hasData && preSync.videos.length === 3 && preSync.tags.filter((t) => t.type === 'custom').length === 2);

  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  $('#syncFavoritesBtn').click(); await wait(200);
  check('启动：调用原生 syncFavorites，进入 running、内联进度可见、无模态',
    syncCalls.includes('favorites') && mockSyncStatus.running === true && $('#syncLiveProgress').hidden === false && $('#syncProgressDialog') === null && document.querySelector('dialog[open]') === null, [...syncCalls]);

  // 页1：夹A(1001) 重叠视频更新 + 新增视频；folderComplete=false。
  window.bilishelfSyncPage(JSON.stringify({
    sessionId: 'sess-1', folderRemoteId: 1001, folderTitle: '远端夹A新名', folderIndex: 0, page: 1,
    folder: { remoteMediaId: 1001, name: '远端夹A新名', sortOrder: 1 },
    videos: [rv('BV1aaaaaaaaa', '新标题A', { uploader: '新UP', coverUrl: 'https://i0.hdslb.com/bfs/archive/new.jpg' }), rv('BV1ddddddddd', '远端新视频')],
    entries: [{ bvid: 'BV1aaaaaaaaa', addedAt: 5000, addedAtText: '' }, { bvid: 'BV1ddddddddd', addedAt: 6000, addedAtText: '' }],
    folderComplete: false
  }));
  await wait(450);
  let cur = (await readCurrent()).data;
  const byBvid = new Map(cur.videos.map((v) => [v.bvid, v]));
  const va = byBvid.get('BV1aaaaaaaaa');
  check('页1：重叠视频保留本地 id=1，远端元数据胜出（标题/UP/封面）',
    va.id === 1 && va.title === '新标题A' && va.uploader === '新UP' && va.coverUrl === 'https://i0.hdslb.com/bfs/archive/new.jpg', va);
  const vd = byBvid.get('BV1ddddddddd');
  check('页1：新增视频获得唯一正整数 id（不冲突）',
    Number.isSafeInteger(vd.id) && vd.id > 0 && !cur.videos.some((v) => v !== vd && v.id === vd.id), vd.id);
  const fByMedia = new Map(cur.folders.filter((f) => f.remoteMediaId != null).map((f) => [String(f.remoteMediaId), f]));
  check('页1：remoteMediaId=1001 夹保留本地 id=1，名称用远端', fByMedia.get('1001').id === 1 && fByMedia.get('1001').name === '远端夹A新名', fByMedia.get('1001'));
  check('页1：本地独有夹（无 remoteMediaId）保留 id=2', cur.folders.find((f) => f.name === '本地独有夹')?.id === 2);
  check('页1：本地独有视频与待裁剪视频保留', byBvid.get('BV1bbbbbbbbb')?.id === 2 && byBvid.get('BV1ccccccccc')?.id === 3);
  const pairs1 = cur.folderItems.map((it) => it.folderId + ':' + it.videoId).sort();
  check('页1：入夹记录追加（1:1 保留、1:3 待裁剪保留、1:4 新增、2:2 保留），无重复 pair',
    JSON.stringify(pairs1) === JSON.stringify(['1:1', '1:3', '1:4', '2:2']) && new Set(pairs1).size === pairs1.length, pairs1);
  check('页1：custom 标签 id=1/2 与关联全保留',
    cur.tags.filter((t) => t.type === 'custom').map((t) => t.id).sort().join(',') === '1,2' &&
    ['1:1', '2:1', '1:2'].every((p) => cur.videoTags.some((vt) => vt.videoId + ':' + vt.tagId === p)), cur.videoTags);
  let vErr = null; try { await app.validateData(cur); } catch (e) { vErr = String(e?.message || e); }
  check('页1：整库通过 validateData', vErr === null, vErr);
  check('页1：落库成功后 ack 推进断点（sessionId/folderIndex/page 正确）',
    ackCalls.length === 1 && ackCalls[0].sessionId === 'sess-1' && ackCalls[0].folderIndex === 0 && ackCalls[0].page === 1, ackCalls);
  const backup1 = await readBackup();
  check('页1：会话开始备份一次（backup=同步前旧库）', backup1 && JSON.stringify(backup1.data) === JSON.stringify(preSync), backup1 ? 'backup exists' : null);
  check('页1：无落库失败回调', failCalls.length === 0, failCalls);

  // 页2：夹完成，seenBvids 仅含 BV1aaaaaaaaa/BV1ddddddddd → 裁剪掉 1:3。
  window.bilishelfSyncPage(JSON.stringify({
    sessionId: 'sess-1', folderRemoteId: 1001, folderTitle: '远端夹A新名', folderIndex: 0, page: 2,
    folder: { remoteMediaId: 1001, name: '远端夹A新名', sortOrder: 1 },
    videos: [], entries: [], folderComplete: true, seenBvids: ['BV1aaaaaaaaa', 'BV1ddddddddd']
  }));
  await wait(450);
  cur = (await readCurrent()).data;
  const pairs2 = cur.folderItems.map((it) => it.folderId + ':' + it.videoId).sort();
  check('页2：folderComplete 按 seenBvids 裁剪该夹（1:3 移除，1:1/1:4/2:2 保留）',
    JSON.stringify(pairs2) === JSON.stringify(['1:1', '1:4', '2:2']), pairs2);
  const recount = new Map();
  for (const it of cur.folderItems) recount.set(it.videoId, (recount.get(it.videoId) || 0) + 1);
  check('页2：folderCount 独立重算一致（被裁剪视频3 归零）',
    cur.videos.every((v) => v.folderCount === (recount.get(v.id) || 0)) && cur.videos.find((v) => v.bvid === 'BV1ccccccccc').folderCount === 0,
    cur.videos.map((v) => ({ bvid: v.bvid, folderCount: v.folderCount })));
  vErr = null; try { await app.validateData(cur); } catch (e) { vErr = String(e?.message || e); }
  check('页2：整库仍通过 validateData', vErr === null, vErr);
  check('页2：夹完成 ack 推进（page=2）', ackCalls.length === 2 && ackCalls[1].page === 2 && ackCalls[1].folderIndex === 0, ackCalls);
  const backup2 = await readBackup();
  check('页2：备份不重复轮换（仍为同步前旧库）', backup2 && JSON.stringify(backup2.data) === JSON.stringify(preSync));
  check('页2：custom 标签与关联仍保留',
    cur.tags.filter((t) => t.type === 'custom').map((t) => t.id).sort().join(',') === '1,2' &&
    ['1:1', '2:1', '1:2'].every((p) => cur.videoTags.some((vt) => vt.videoId + ':' + vt.tagId === p)));

  // ---- 同步中不锁 UI：浏览/打标签/导出/富化照常 ----
  await applyStatus({ phase: 'running', running: true, paused: false, manualPaused: false, folderIndex: 1, folderTotal: 2, videosProcessed: 4, currentFolderTitle: '夹B' });
  check('不锁UI：同步中无模态对话框打开', document.querySelector('dialog[open]') === null && $('#syncProgressDialog') === null);
  check('不锁UI：同步中导出/管理标签按钮可用', $('#exportSettingsBtn').disabled === false && $('#manageTagsBtn').disabled === false);
  check('不锁UI：同步中富化开始按钮不被同步阻塞', $('#tagEnrichStartBtn').disabled === false, $('#tagEnrichStartBtn').disabled);
  const exportPayload = app.buildExportPayload(clone(cur));
  const exportParsed = JSON.parse(exportPayload.content);
  check('不锁UI：同步中导出载荷可构建且含视频', exportPayload && typeof exportPayload.filename === 'string' && Array.isArray(exportParsed.videos) && exportParsed.videos.length === cur.videos.length, exportParsed?.videos?.length);
  // 真实打标签：进入视频详情 → 管理标签 → 新增 custom 标签 → 串行队列落库持久化。
  $('#bottomNav [data-nav="all"]').click(); await wait(150);
  const firstVideoBtn = $('#videoList .video-main');
  check('不锁UI：同步中可浏览视频列表', Boolean(firstVideoBtn), $('#videoList')?.children.length);
  if (firstVideoBtn) {
    firstVideoBtn.click(); await wait(150);
    const manageBtn = $('#detailContent .tag-manage-open');
    if (manageBtn) {
      manageBtn.click(); await wait(120);
      $('#videoTagInput').value = '同步中新增标签';
      $('#videoTagAddBtn').click(); await wait(400);
      const afterTag = (await readCurrent()).data;
      const newTag = afterTag.tags.find((t) => t.name === '同步中新增标签');
      check('不锁UI：同步中打标签经串行队列落库持久化（新建 custom + 关联）',
        newTag?.type === 'custom' && afterTag.videoTags.some((vt) => vt.tagId === newTag.id), newTag);
      $('#videoTagDialog').close(); await wait(80);
    } else { check('不锁UI：详情页管理标签按钮存在', false, 'no manage btn'); }
  }
  $('#bottomNav [data-nav="settings"]').click(); await wait(120);

  // ---- 风控暂停：仅手动续（与插件原版一致，不自动续）----
  await applyStatus({ phase: 'paused', running: true, paused: true, manualPaused: false, riskCount: 1, nextRunAt: null, lastError: 'HTTP 412', checkpointExists: true });
  const riskText = $('#syncLiveProgress').textContent;
  check('风控：暂停文案提示手动继续、不含“自动继续”', riskText.includes('风控') && riskText.includes('手动') && !riskText.includes('自动继续'), riskText);
  check('风控：暂停时继续按钮可见、暂停按钮隐藏、控制行可见',
    $('#syncResumeBtn').hidden === false && $('#syncPauseBtn').hidden === true && $('#syncControlRow').hidden === false);
  check('风控：暂停时无倒计时（nextRunAt=null）', !riskText.includes('后自动继续'), riskText);
  const resumeBefore = syncCalls.filter((c) => c === 'resume').length;
  $('#syncResumeBtn').click(); await wait(200);
  check('风控：点继续调用原生 syncResume 并恢复 running',
    syncCalls.filter((c) => c === 'resume').length === resumeBefore + 1 && mockSyncStatus.phase === 'running' && $('#syncResumeBtn').hidden === true && $('#syncPauseBtn').hidden === false, syncCalls);

  // ---- 手动暂停/停止 ----
  await applyStatus({ phase: 'running', running: true, paused: false, manualPaused: false });
  $('#syncPauseBtn').click(); await wait(200);
  check('手动暂停：调用原生 syncPause，phase=paused（manualPaused）、继续可见',
    syncCalls.includes('pause') && mockSyncStatus.phase === 'paused' && mockSyncStatus.manualPaused === true && $('#syncResumeBtn').hidden === false, syncCalls);
  $('#syncResumeBtn').click(); await wait(200);
  check('手动继续：调用原生 syncResume 恢复 running', mockSyncStatus.phase === 'running' && syncCalls.filter((c) => c === 'resume').length >= 2);
  $('#syncStopBtn').click(); await wait(200);
  check('停止：调用原生 syncStop，phase=stopped、保留断点、控制行隐藏',
    syncCalls.includes('stop') && mockSyncStatus.phase === 'stopped' && mockSyncStatus.checkpointExists === true && $('#syncControlRow').hidden === true, syncCalls);

  // ---- 断点横幅：继续上次同步 / 放弃断点 ----
  await applyStatus({ phase: 'stopped', running: false, paused: false, manualPaused: false, checkpointExists: true });
  check('断点横幅：非运行且有断点时横幅可见、同步按钮禁用',
    $('#syncCheckpointBanner').hidden === false && $('#syncFavoritesBtn').disabled === true);
  const resumeBefore2 = syncCalls.filter((c) => c === 'resume').length;
  $('#syncCheckpointResumeBtn').click(); await wait(1200);
  check('断点横幅：继续上次同步调用原生 syncResume 并进入 running、横幅隐藏',
    syncCalls.filter((c) => c === 'resume').length === resumeBefore2 + 1 && mockSyncStatus.running === true && $('#syncCheckpointBanner').hidden === true, syncCalls);
  await applyStatus({ phase: 'stopped', running: false, paused: false, manualPaused: false, checkpointExists: true });
  $('#syncCheckpointDiscardBtn').click(); await wait(1200);
  check('断点横幅：放弃断点调用原生 syncCancel、清断点、横幅隐藏、同步按钮恢复',
    syncCalls.includes('cancel') && mockSyncStatus.checkpointExists === false && $('#syncCheckpointBanner').hidden === true && $('#syncFavoritesBtn').disabled === false, syncCalls);

  // ---- 代际守卫：整库替换前入队的旧同步页被作废，不污染新库 ----
  await applyStatus({ phase: 'running', running: true, paused: false, manualPaused: false, checkpointExists: true, sessionId: 'sess-2' });
  const guardFixture = base({
    folders: [folder(1, '守卫夹', 9009, 1)],
    videos: [video(1, 'BV1guardAAAA', '守卫视频', { folderCount: 1 })],
    folderItems: [{ id: 1, folderId: 1, videoId: 1, addedAt: 1, addedAtText: '' }],
    tags: [], videoTags: []
  });
  window.bilishelfSyncPage(JSON.stringify({
    sessionId: 'sess-2', folderRemoteId: 8008, folderTitle: '过期夹', folderIndex: 0, page: 1,
    folder: { remoteMediaId: 8008, name: '过期夹', sortOrder: 1 },
    videos: [rv('BV1staleXXXX', '过期视频')], entries: [{ bvid: 'BV1staleXXXX', addedAt: 1, addedAtText: '' }],
    folderComplete: false
  }));
  await app.importJsonText(JSON.stringify(guardFixture), 'sync-guard.json');
  await wait(450);
  const afterGuard = (await readCurrent()).data;
  check('代际守卫：整库替换前入队的旧同步页被丢弃，不污染新库',
    !afterGuard.videos.some((v) => v.bvid === 'BV1staleXXXX') && !afterGuard.folders.some((f) => String(f.remoteMediaId) === '8008') && afterGuard.videos.some((v) => v.bvid === 'BV1guardAAAA'),
    afterGuard.videos.map((v) => v.bvid));

  // ---- 退出登录降级 ----
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  $('#biliLoginBtn').click(); await wait(100);
  check('退出登录：回到未登录、同步按钮禁用', $('#syncLoginInfo').textContent.includes('未登录') && $('#syncFavoritesBtn').disabled === true);
  delete window.BiliShelfNative;

  info.syncV2 = { acks: ackCalls.length, fails: failCalls.length, syncCalls: syncCalls.length, finalVideos: afterGuard.videos.length };
  info.totalChecks = checks.length;
  return { checks, info };
}
