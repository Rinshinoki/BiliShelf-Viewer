// v1.5.0 自测（由 viewer-selftest.mjs 注入）：选夹同步、官方标签范围、风控温和提醒。
// 在真实查看器页面内执行；断言只依据 DOM / 独立夹具 / bridge mock，不调用产品内部函数推算期望。
async function runV15Test() {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const app = window.BiliShelfApp;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  window.confirm = () => true;

  const folder = (id, name, sortOrder) => ({
    id, name, description: '', remoteMediaId: null, sortOrder, deletedAt: null,
    createdAt: 1, updatedAt: 1, groupName: null
  });
  const video = (id, bvid, folderCount, deletedAt = null) => ({
    id, bvid, title: '范围夹具视频' + id, uploader: 'UP' + id,
    coverUrl: 'https://i0.hdslb.com/bfs/archive/' + id + '.jpg', description: '',
    uploaderSpaceUrl: '', bvidUrl: 'https://www.bilibili.com/video/' + bvid + '/',
    publishAt: null, publishAtText: '', favoriteAt: null, favoriteAtText: '',
    isInvalid: false, deletedAt, createdAt: 1, updatedAt: 1, folderCount
  });
  const fixture = {
    meta: { version: 'v1', exportedAt: 1, exportedAtText: '1970-01-01 08:00:01', source: 'bilishelf-extension-local' },
    folders: [folder(1, '筛选夹A', 1), folder(2, '筛选夹B', 2), folder(3, '筛选夹C', 3)],
    videos: [
      video(1, 'BV1v15Aaaaa1', 1), video(2, 'BV1v15Aaaaa2', 1),
      video(3, 'BV1v15Aaaaa3', 2), video(4, 'BV1v15Aaaaa4', 1),
      video(5, 'BV1v15Aaaaa5', 1), video(6, 'BV1v15Aaaaa6', 0),
      video(7, 'BV1v15Aaaaa7', 1, 123), video(8, 'BV1v15Aaaaa8', 1)
    ],
    folderItems: [
      { id: 1, folderId: 1, videoId: 1, addedAt: 1, addedAtText: '' },
      { id: 2, folderId: 1, videoId: 2, addedAt: 2, addedAtText: '' },
      { id: 3, folderId: 1, videoId: 3, addedAt: 3, addedAtText: '' },
      { id: 4, folderId: 2, videoId: 3, addedAt: 4, addedAtText: '' },
      { id: 5, folderId: 2, videoId: 4, addedAt: 5, addedAtText: '' },
      { id: 6, folderId: 3, videoId: 5, addedAt: 6, addedAtText: '' },
      { id: 7, folderId: 1, videoId: 7, addedAt: 7, addedAtText: '' },
      { id: 8, folderId: 1, videoId: 8, addedAt: 8, addedAtText: '' }
    ],
    tags: [
      { id: 1, name: '已有系统', type: 'system', createdAt: 1 },
      { id: 2, name: '仅有自定义', type: 'custom', createdAt: 1 }
    ],
    videoTags: [{ id: 1, videoId: 1, tagId: 1 }, { id: 2, videoId: 8, tagId: 2 }],
    articleFolders: [], followedUps: [], comments: [], articles: []
  };
  await app.importJsonText(JSON.stringify(fixture), 'v15-fixture.json');
  await wait(160);
  check('v1.5.0 夹具：导入成功（8 视频/3 夹，含已删除与孤儿）', app.getSnapshot().hasData);

  const idsOf = (list) => list.map((x) => x.id);
  const allCandidates = app.computeTagEnrichCandidates(clone(fixture));
  check('范围候选：省略范围保留原全部候选（2,3,4,5,6,8，含孤儿6）',
    JSON.stringify(idsOf(allCandidates)) === JSON.stringify([2, 3, 4, 5, 6, 8]), allCandidates);
  check('范围候选：夹A只含 [2,3,8]，排除系统已标记1/已删除7',
    JSON.stringify(idsOf(app.computeTagEnrichCandidates(clone(fixture), [1]))) === JSON.stringify([2, 3, 8]));
  check('范围候选：夹B含 [3,4]', JSON.stringify(idsOf(app.computeTagEnrichCandidates(clone(fixture), [2]))) === JSON.stringify([3, 4]));
  check('范围候选：夹A+夹B并集去重 [2,3,4,8]，不含孤儿6与夹C的5',
    JSON.stringify(idsOf(app.computeTagEnrichCandidates(clone(fixture), [1, 2]))) === JSON.stringify([2, 3, 4, 8]));
  check('范围候选：夹C [5]；空数组 []；未知夹 []',
    JSON.stringify(idsOf(app.computeTagEnrichCandidates(clone(fixture), [3]))) === JSON.stringify([5]) &&
    app.computeTagEnrichCandidates(clone(fixture), []).length === 0 &&
    app.computeTagEnrichCandidates(clone(fixture), [999]).length === 0);
  check('范围候选：Set 选择与数组结果一致',
    JSON.stringify(idsOf(app.computeTagEnrichCandidates(clone(fixture), new Set([1, 3])))) === JSON.stringify([2, 3, 5, 8]));

  // ---- mock 桥：覆盖新范围能力，同时保留 v1.4 接口 ----
  let login = { loggedIn: false, mid: 0, uname: '' };
  let folderMode = 'error';
  let folderRequests = 0;
  const syncCalls = [];
  const enrichStartCalls = [];
  const mockSyncStatus = {
    phase: 'idle', running: false, paused: false, manualPaused: false,
    folderIndex: 0, folderTotal: 0, videosProcessed: 0, currentFolderTitle: '',
    nextRunAt: null, riskCount: 0, retryAttempt: 0, lastError: null,
    scopeMediaIds: [], sessionId: null, checkpointExists: false
  };
  let mockProgress = {
    phase: 'idle', running: false, paused: false, processed: 0, total: 0, succeeded: 0,
    empty: 0, failed: 0, tagsBound: 0, totalMissing: 0, nextRunAt: 0, retryAttempt: 0,
    riskCount: 0, lastError: '', batchSize: 5, intervalSeconds: 20
  };
  const folderPayload = {
    ok: true,
    folders: [
      { remoteMediaId: 9001, title: '远端夹甲', mediaCount: 12 },
      { remoteMediaId: 9002, title: '远端夹乙', mediaCount: 0 },
      { remoteMediaId: 9003, title: '<b>远端夹丙</b>', mediaCount: 7 },
      { remoteMediaId: 9001, title: '重复甲', mediaCount: 99 },
      { remoteMediaId: -1, title: '无效负ID', mediaCount: 1 },
      { remoteMediaId: 9004, title: '   ', mediaCount: 1 }
    ]
  };
  window.BiliShelfNative = {
    biliLoginStatus: () => JSON.stringify(login),
    biliQrLoginStart: () => {},
    biliQrLoginCancel: () => {},
    biliLogout: () => { login.loggedIn = false; return true; },
    biliListFolders: () => {
      folderRequests += 1;
      setTimeout(() => {
        window.bilishelfFoldersList(JSON.stringify(folderMode === 'ok'
          ? folderPayload
          : folderMode === 'malformed'
            ? { ok: true }
            : { ok: false, error: '暂时无法读取收藏夹' }));
      }, 20);
    },
    syncFavorites: function () {
      syncCalls.push({ kind: 'legacy', argc: arguments.length, arg: arguments[0] });
      Object.assign(mockSyncStatus, {
        phase: 'running', running: true, paused: false, manualPaused: false,
        checkpointExists: true, sessionId: 'legacy-session', folderTotal: 3,
        folderIndex: 0, scopeMediaIds: [9001, 9002, 9003], riskCount: 0, lastError: null
      });
    },
    syncFavoritesScoped: function (json) {
      syncCalls.push({ kind: 'scoped', json });
      Object.assign(mockSyncStatus, {
        phase: 'running', running: true, paused: false, manualPaused: false,
        checkpointExists: true, sessionId: 'scoped-session', folderTotal: 2,
        folderIndex: 0, scopeMediaIds: [9001, 9003], riskCount: 0, lastError: null
      });
    },
    syncResume: () => {
      syncCalls.push({ kind: 'resume' });
      Object.assign(mockSyncStatus, { phase: 'running', running: true, paused: false, manualPaused: false, nextRunAt: null });
    },
    syncPause: () => { syncCalls.push({ kind: 'pause' }); Object.assign(mockSyncStatus, { phase: 'paused', running: true, paused: true, manualPaused: true }); },
    syncStop: () => { syncCalls.push({ kind: 'stop' }); Object.assign(mockSyncStatus, { phase: 'stopped', running: false, paused: false, manualPaused: false }); },
    syncCancel: () => { syncCalls.push({ kind: 'cancel' }); Object.assign(mockSyncStatus, { phase: 'idle', running: false, paused: false, manualPaused: false, checkpointExists: false, sessionId: null }); },
    syncStatus: () => JSON.stringify(mockSyncStatus),
    syncPageAck: () => {}, syncPageFail: () => {},
    tagsEnrichStart: (json, batch, interval) => {
      const parsed = JSON.parse(json);
      enrichStartCalls.push({ json, ids: parsed.map((x) => x.id), batch, interval });
      Object.assign(mockProgress, { phase: 'running', running: true, paused: false, total: parsed.length, totalMissing: parsed.length, batchSize: batch, intervalSeconds: interval });
    },
    tagsEnrichPause: () => { Object.assign(mockProgress, { phase: 'paused', running: false, paused: true }); },
    tagsEnrichResume: () => { Object.assign(mockProgress, { phase: 'running', running: true, paused: false }); },
    tagsEnrichStop: () => { Object.assign(mockProgress, { phase: 'idle', running: false, paused: false, processed: 0, total: 0, totalMissing: 0 }); },
    tagsEnrichStatus: () => JSON.stringify(mockProgress)
  };

  $('#bottomNav [data-nav="settings"]').click(); await wait(140);
  check('富化范围 UI：未登录时同步范围隐藏；本地范围显示且默认全选3夹',
    $('#syncScopeBox').hidden === true && $('#enrichScopeBox').hidden === false &&
    $$('#enrichScopeList input[data-enrich-folder-id]').length === 3 &&
    $$('#enrichScopeList input[data-enrich-folder-id]').every((x) => x.checked) &&
    $('#enrichScopeSummary').textContent.includes('全部收藏夹') && $('#enrichScopeSummary').textContent.includes('待抓取 6 个视频'),
    { hidden: $('#enrichScopeBox').hidden, summary: $('#enrichScopeSummary').textContent });
  $('#enrichScopeToggleBtn').click(); await wait(30);
  check('富化范围 UI：展开显示本地收藏夹与每夹待补数', $('#enrichScopePanel').hidden === false && $('#enrichScopeList').textContent.includes('筛选夹A') && $('#enrichScopeList').textContent.includes('待补 3 个'));

  const findEnrichInput = (id) => $$('#enrichScopeList input[data-enrich-folder-id]').find((x) => x.dataset.enrichFolderId === id);
  findEnrichInput('3').click(); await wait(40);
  check('富化范围 UI：取消夹C后摘要变为已选2/3、候选缩为4且开始仍可用',
    $('#enrichScopeSummary').textContent.includes('已选 2 / 3 个收藏夹') && $('#tagEnrichCandidateNote').textContent.includes('待抓取 4 个视频') && $('#tagEnrichStartBtn').disabled === false,
    { summary: $('#enrichScopeSummary').textContent, note: $('#tagEnrichCandidateNote').textContent });
  $('#tagEnrichStartBtn').click(); await wait(80);
  const scopedEnrichCall = enrichStartCalls[enrichStartCalls.length - 1];
  check('富化启动：传入选夹A+B的并集 [2,3,4,8]，不含夹C/孤儿/系统已标记',
    JSON.stringify(scopedEnrichCall?.ids) === JSON.stringify([2, 3, 4, 8]), scopedEnrichCall);
  check('富化运行中：范围复选框与全选/清空被锁定，开始按钮隐藏',
    $$('#enrichScopeList input[data-enrich-folder-id]').every((x) => x.disabled) && $('#enrichScopeAllBtn').disabled === true && $('#enrichScopeClearBtn').disabled === true && $('#tagEnrichStartBtn').hidden === true);
  $('#tagEnrichStopBtn').click(); await wait(80);
  check('富化停止后：范围恢复可编辑，保留此前选择', app.getTagEnrichSnapshot().phase === 'idle' && $$('#enrichScopeList input[data-enrich-folder-id]').every((x) => !x.disabled) && $('#enrichScopeSummary').textContent.includes('已选 2 / 3'));
  $('#enrichScopeClearBtn').click(); await wait(40);
  check('富化范围：清空后0选、开始按钮禁用并提示至少选一个',
    $$('#enrichScopeList input[data-enrich-folder-id]').every((x) => !x.checked) && $('#tagEnrichStartBtn').disabled === true &&
    $('#enrichScopeSummary').textContent.includes('未选择收藏夹') && $('#tagEnrichCandidateNote').textContent.includes('至少一个'),
    { summary: $('#enrichScopeSummary').textContent, note: $('#tagEnrichCandidateNote').textContent });
  $('#enrichScopeAllBtn').click(); await wait(40);
  check('富化范围：全选恢复默认全部6候选（含孤儿与未入夹语义）',
    $$('#enrichScopeList input[data-enrich-folder-id]').every((x) => x.checked) && $('#enrichScopeSummary').textContent.includes('全部收藏夹') && $('#tagEnrichCandidateNote').textContent.includes('待抓取 6 个视频'));

  // ---- 同步范围：先测旧无参路径，再测列夹失败/重试与多选 ----
  check('登录前：同步范围隐藏且登录按钮可用', $('#syncScopeBox').hidden === true && $('#biliLoginBtn').disabled === false);
  $('#biliLoginBtn').click(); await wait(60);
  login = { loggedIn: true, mid: 123, uname: '范围测试用户' };
  window.bilishelfQrStatus('success', '登录成功'); await wait(80);
  check('登录成功：显示同步范围，默认提示全部收藏夹', $('#syncScopeBox').hidden === false && $('#syncScopeSummary').textContent.includes('默认同步全部收藏夹'));
  $('#syncFavoritesBtn').click(); await wait(100);
  const legacyCall = syncCalls[syncCalls.length - 1];
  check('旧无参全量：未打开选夹时调用 syncFavorites() 且不传范围、不请求列表',
    legacyCall?.kind === 'legacy' && legacyCall.argc === 0 && folderRequests === 0, legacyCall);
  Object.assign(mockSyncStatus, { phase: 'idle', running: false, paused: false, manualPaused: false, checkpointExists: false, sessionId: null, scopeMediaIds: [] });
  window.bilishelfSyncDone(JSON.stringify({ ok: false, error: '范围测试重置' })); await wait(100);

  $('#syncScopeToggleBtn').click();
  check('同步范围加载中：显示加载中、开始按钮禁用、面板展开',
    $('#syncScopeLoading').hidden === false && $('#syncFavoritesBtn').disabled === true && $('#syncScopePanel').hidden === false);
  await wait(70);
  check('列夹失败：显示错误与重试入口，回退全量仍可开始',
    $('#syncScopeRetryBtn').hidden === false && $('#syncScopeError').hidden === false && $('#syncScopeError').textContent.includes('暂时无法读取收藏夹') &&
    $('#syncScopeSummary').textContent.includes('仍可同步全部收藏夹') && $('#syncFavoritesBtn').disabled === false,
    { error: $('#syncScopeError').textContent, summary: $('#syncScopeSummary').textContent, disabled: $('#syncFavoritesBtn').disabled });
  folderMode = 'malformed';
  $('#syncScopeRetryBtn').click(); await wait(80);
  check('列夹异常载荷：ok:true 但缺 folders 数组按失败处理并保留下一次重试入口',
    $('#syncScopeError').hidden === false && $('#syncScopeError').textContent.includes('格式异常') &&
    $('#syncScopeRetryBtn').hidden === false && $('#syncFavoritesBtn').disabled === false);
  folderMode = 'ok';
  $('#syncScopeRetryBtn').click(); await wait(80);
  const syncInputs = () => $$('#syncScopeList input[data-sync-folder-id]');
  check('列夹成功：过滤重复/无效项，仅3夹且名称视频数按文本展示（无HTML注入）',
    syncInputs().length === 3 && $('#syncScopeList').textContent.includes('远端夹甲') && $('#syncScopeList').textContent.includes('12 个视频') &&
    $('#syncScopeList').textContent.includes('<b>远端夹丙</b>') && !$('#syncScopeList').querySelector('b'),
    $('#syncScopeList').textContent);
  check('列夹成功：默认全选、摘要已选全部3夹、开始按钮可用、错误与重试隐藏',
    syncInputs().every((x) => x.checked) && $('#syncScopeSummary').textContent.includes('已选全部 3 个收藏夹') &&
    $('#syncFavoritesBtn').disabled === false && $('#syncScopeRetryBtn').hidden === true && $('#syncScopeError').hidden === true,
    $('#syncScopeSummary').textContent);
  const requestsBeforeRefresh = folderRequests;
  $('#syncScopeRefreshBtn').click(); await wait(60);
  check('同步范围：成功后可用刷新列表重新读取远端夹', folderRequests === requestsBeforeRefresh + 1 &&
    syncInputs().length === 3 && syncInputs().every((x) => x.checked) && $('#syncScopeRefreshBtn').disabled === false);

  syncInputs().find((x) => x.dataset.syncFolderId === '9002').click(); await wait(40);
  check('同步范围：取消远端夹乙后摘要已选2/3，开始仍可用', $('#syncScopeSummary').textContent.includes('已选 2 / 3 个收藏夹') && $('#syncFavoritesBtn').disabled === false);
  $('#syncScopeClearBtn').click(); await wait(40);
  check('同步范围：清空后0选、开始按钮禁用并提示至少选择一个',
    syncInputs().every((x) => !x.checked) && $('#syncFavoritesBtn').disabled === true && $('#syncScopeSummary').textContent.includes('未选择收藏夹'));
  $('#syncScopeAllBtn').click(); await wait(40);
  check('同步范围：全选恢复3夹与开始可用', syncInputs().every((x) => x.checked) && $('#syncFavoritesBtn').disabled === false);
  syncInputs().find((x) => x.dataset.syncFolderId === '9002').click(); await wait(40);
  $('#syncFavoritesBtn').click(); await wait(100);
  const scopedCall = syncCalls[syncCalls.length - 1];
  check('带范围同步：优先调用 syncFavoritesScoped，仅传所选的 [9001,9003]',
    scopedCall?.kind === 'scoped' && JSON.stringify(JSON.parse(scopedCall.json)) === JSON.stringify({ mediaIds: [9001, 9003] }), scopedCall);
  check('带范围同步：运行中范围复选框/切换被锁定；摘要显示当前同步范围2夹',
    syncInputs().every((x) => x.disabled) && $('#syncScopeToggleBtn').disabled === true && $('#syncScopeSummary').textContent.includes('当前同步范围：2 个收藏夹'),
    { summary: $('#syncScopeSummary').textContent, disabled: syncInputs().map((x) => x.disabled) });

  // ---- 风控：温和弹窗只对“运行中且非手动”的 paused 提醒，同一阶段只弹一次 ----
  check('风控提醒准备：内部运行状态没有残留对话框', $('#syncRiskDialog').open === false);
  const riskStatus = { phase: 'paused', running: true, paused: true, manualPaused: false, riskCount: 1, nextRunAt: null, lastError: 'B站接口请求失败（412）', checkpointExists: true };
  Object.assign(mockSyncStatus, riskStatus);
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(30);
  const riskDialogText = $('#syncRiskDialog').textContent;
  check('风控弹窗：自动暂停时弹出温和提醒（dialog[open]、无红色警告、文案含断点已保存与等待建议）',
    $('#syncRiskDialog').open === true && $('#syncRiskDialog').classList.contains('gentle-dialog') &&
    riskDialogText.includes('先歇一会儿') && riskDialogText.includes('断点都保存好了') && riskDialogText.includes('等待一段时间'),
    riskDialogText);
  check('风控提示：开始/继续按钮旁的可读小字含等待与不要连续点击',
    $('#syncRiskHint').hidden === false && $('#syncRiskHint').classList.contains('muted') &&
    $('#syncRiskHint').textContent.includes('等待一段时间') && $('#syncRiskHint').textContent.includes('不要连续多次点击'));
  check('风控行为不变：仍显示手动继续文案，没有自动继续倒计时',
    $('#syncLiveProgress').textContent.includes('手动') && !$('#syncLiveProgress').textContent.includes('后自动继续') && $('#syncResumeBtn').hidden === false);
  $('#closeSyncRiskBtn').click(); await wait(30);
  check('风控弹窗：知道了关闭', $('#syncRiskDialog').open === false);
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(1100);
  check('风控弹窗：同一暂停反复轮询不重复弹出，且不会自动调用 syncResume',
    $('#syncRiskDialog').open === false && mockSyncStatus.phase === 'paused' && !syncCalls.some((c) => c.kind === 'resume'));

  Object.assign(mockSyncStatus, { phase: 'running', running: true, paused: false, manualPaused: false, nextRunAt: null });
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(30);
  Object.assign(mockSyncStatus, { phase: 'paused', running: true, paused: true, manualPaused: true });
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(30);
  check('风控弹窗：手动暂停不弹出温和提醒', $('#syncRiskDialog').open === false && mockSyncStatus.manualPaused === true);
  Object.assign(mockSyncStatus, { phase: 'running', running: true, paused: false, manualPaused: false });
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(30);
  Object.assign(mockSyncStatus, { phase: 'paused', running: true, paused: true, manualPaused: false, riskCount: 2, lastError: 'B站风控拦截（-412）' });
  window.bilishelfSyncProgress(JSON.stringify(mockSyncStatus)); await wait(30);
  check('风控弹窗：恢复运行后再次风控暂停，作为新阶段再提醒一次', $('#syncRiskDialog').open === true);
  $('#closeSyncRiskBtn').click(); await wait(20);
  const resumesBefore = syncCalls.filter((c) => c.kind === 'resume').length;
  $('#syncResumeBtn').click(); await wait(120);
  check('风控继续：按钮调用 syncResume 并恢复 running，提醒弹窗已关闭',
    syncCalls.filter((c) => c.kind === 'resume').length === resumesBefore + 1 && mockSyncStatus.phase === 'running' && $('#syncRiskDialog').open === false);

  info.v15 = { checks: checks.length, folders: 3, candidates: 6, scopedEnrichIds: scopedEnrichCall?.ids || [], scopedSync: scopedCall?.json || null };
  return { checks, info };
}
