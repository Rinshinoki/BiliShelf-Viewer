// v1.3.0 Task C 官方标签批量富化 自测（由 viewer-selftest.mjs 注入）。
// 期望值独立推算；持久化经直接读取 IndexedDB（BiliShelfViewer/kv/current）核对，不复用查看器内部函数。
async function runTagsEnrichTest() {
  const sel = (s) => (/^[#.[]/.test(s) || /[\s:>]/.test(s) ? s : '#' + s);
  const $ = (s) => document.querySelector(sel(s));
  const $$ = (s) => [...document.querySelectorAll(sel(s))];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const info = {};
  const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); };
  const app = window.BiliShelfApp;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  window.confirm = () => true;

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

  // 夹具：v1 有 system 标签；v2 仅 custom；v3/v5 无标签；v4 已删除无标签。候选应为 [2,3,5]。
  const vid = (id, bvid, deletedAt) => ({
    id, bvid, title: '视频' + id, uploader: 'UP' + id, coverUrl: 'https://i0.hdslb.com/bfs/archive/' + id + '.jpg',
    description: '', uploaderSpaceUrl: '', bvidUrl: 'https://www.bilibili.com/video/' + bvid + '/',
    publishAt: null, publishAtText: '', favoriteAt: null, favoriteAtText: '', isInvalid: false,
    deletedAt: deletedAt ?? null, createdAt: 1, updatedAt: 1, folderCount: 1
  });
  const fixture = {
    meta: { version: 'v1', exportedAt: 1, exportedAtText: '1970-01-01 08:00:01', source: 'bilishelf-extension-local' },
    folders: [{ id: 1, name: '夹A', description: '', remoteMediaId: null, sortOrder: 1, deletedAt: null, createdAt: 1, updatedAt: 1, groupName: null }],
    videos: [vid(1, 'BV1enrAaaaaa'), vid(2, 'BV1enrBbbbbb'), vid(3, 'BV1enrCccccc'), vid(4, 'BV1enrDddddd', 5), vid(5, 'BV1enrEeeeee')],
    folderItems: [1, 2, 3, 4, 5].map((i) => ({ id: i, folderId: 1, videoId: i, addedAt: i * 1000, addedAtText: '' })),
    tags: [{ id: 1, name: '系统标签', type: 'system', createdAt: 1 }, { id: 2, name: '旧自定义', type: 'custom', createdAt: 1 }, { id: 3, name: '官方同名', type: 'custom', createdAt: 1 }],
    videoTags: [{ id: 1, videoId: 1, tagId: 1 }, { id: 2, videoId: 2, tagId: 2 }],
    articleFolders: [], followedUps: [], comments: [], articles: []
  };
  await app.importJsonText(JSON.stringify(fixture), 'enrich-fixture.json');
  await wait(100);
  check('富化夹具：导入成功（5 视频/3 标签）', app.getSnapshot().hasData);

  // ===== 候选计算（纯函数，独立推算期望 [2,3,5]）=====
  const candidates = app.computeTagEnrichCandidates(clone(fixture));
  check('候选：缺 system 标签的活跃视频按 id 升序 [{id,bvid}]',
    JSON.stringify(candidates) === JSON.stringify([{ id: 2, bvid: 'BV1enrBbbbbb' }, { id: 3, bvid: 'BV1enrCccccc' }, { id: 5, bvid: 'BV1enrEeeeee' }]), candidates);
  check('候选：排除已有 system 标签(v1)与已删除(v4)', !candidates.some((c) => c.id === 1 || c.id === 4));
  check('候选：非法/空输入返回 []', JSON.stringify(app.computeTagEnrichCandidates(null)) === '[]' && JSON.stringify(app.computeTagEnrichCandidates({})) === '[]');

  // ===== 绑定（原位修改，独立夹具副本）=====
  const d1 = clone(fixture);
  const added1 = app.bindSystemTagNames(d1, 3, ['官方标签A', '官方标签B']);
  const tagA = d1.tags.find((t) => t.name === '官方标签A');
  const tagB = d1.tags.find((t) => t.name === '官方标签B');
  check('绑定：新建 system 标签（id 唯一）并返回新增关联数 2',
    added1 === 2 && tagA?.type === 'system' && tagB?.type === 'system' && new Set(d1.tags.map((t) => t.id)).size === d1.tags.length, { added1, tagA, tagB });
  check('绑定：videoTags 关联正确且 id 唯一',
    d1.videoTags.filter((vt) => vt.videoId === 3).length === 2 && new Set(d1.videoTags.map((vt) => vt.id)).size === d1.videoTags.length);
  const added2 = app.bindSystemTagNames(d1, 3, ['官方标签A', ' 官方标签a ', '官方标签A']);
  check('绑定：复用同名 system（trim+大小写规范化），不重复建标签/关联',
    added2 === 0 && d1.tags.filter((t) => t.name.toLowerCase() === '官方标签a').length === 1 && d1.videoTags.filter((vt) => vt.videoId === 3).length === 2);
  const added3 = app.bindSystemTagNames(d1, 5, ['uncategorized', 'UNCATEGORIZED', '未分类', '  ', '有效标签']);
  check('绑定：屏蔽 uncategorized/未分类（小写比较）与空名，仅绑定有效标签',
    added3 === 1 && d1.tags.some((t) => t.name === '有效标签') && !d1.tags.some((t) => ['uncategorized', '未分类'].includes(t.name.toLowerCase())));
  const added4 = app.bindSystemTagNames(d1, 5, ['官方同名']);
  check('绑定：仅有同名 custom 时复用该标签（插件 ensureSystemTagByName 行为），custom 定义不变',
    added4 === 1 && !d1.tags.some((t) => t.name === '官方同名' && t.type === 'system') && d1.videoTags.some((vt) => vt.videoId === 5 && vt.tagId === 3) && d1.tags.find((t) => t.id === 3).type === 'custom');
  check('绑定：未知 videoId 返回 0 不改库', app.bindSystemTagNames(d1, 999, ['X']) === 0);
  const folderCountBefore = d1.videos.map((v) => v.folderCount).join(',');
  let vErr = null; try { await app.validateData(d1); } catch (e) { vErr = String(e?.message || e); }
  check('绑定：编辑后整库通过 validateData，folderCount 未被改动', vErr === null && d1.videos.map((v) => v.folderCount).join(',') === folderCountBefore, vErr);

  // ===== UI：无桥降级 =====
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('UI：官方标签卡片存在，批大小默认 5（1–10）、间隔默认 20（20–300）',
    Boolean($('#tagEnrichCard')) && $('#tagEnrichBatchSize').value === '5' && $('#tagEnrichBatchSize').min === '1' && $('#tagEnrichBatchSize').max === '10' && $('#tagEnrichInterval').value === '20' && $('#tagEnrichInterval').min === '20' && $('#tagEnrichInterval').max === '300');
  check('UI：无桥时开始禁用并显示 APK 提示', $('#tagEnrichStartBtn').disabled === true && $('#tagEnrichBridgeNote').hidden === false);
  check('UI：候选提示显示待抓取 3 个视频', $('#tagEnrichCandidateNote').textContent.includes('3'), $('#tagEnrichCandidateNote').textContent);

  // ===== mock 桥：完整流程 =====
  const enrichCalls = [];
  const mockLogin = { loggedIn: true, mid: 123, uname: '测试用户' };
  const mockProgress = { phase: 'idle', running: false, paused: false, processed: 0, total: 0, succeeded: 0, empty: 0, failed: 0, tagsBound: 0, totalMissing: 0, nextRunAt: 0, retryAttempt: 0, riskCount: 0, lastError: '', batchSize: 5, intervalSeconds: 20 };
  const syncCalls = [];
  window.BiliShelfNative = {
    tagsEnrichStart: (json, batch, interval) => { enrichCalls.push({ op: 'start', json, batch, interval }); Object.assign(mockProgress, { phase: 'running', running: true, paused: false, total: JSON.parse(json).length, totalMissing: JSON.parse(json).length, batchSize: batch, intervalSeconds: interval }); },
    tagsEnrichPause: () => { enrichCalls.push({ op: 'pause' }); Object.assign(mockProgress, { phase: 'paused', running: false, paused: true }); },
    tagsEnrichResume: () => { enrichCalls.push({ op: 'resume' }); Object.assign(mockProgress, { phase: 'running', running: true, paused: false }); },
    tagsEnrichStop: () => { enrichCalls.push({ op: 'stop' }); Object.assign(mockProgress, { phase: 'idle', running: false, paused: false, processed: 0, total: 0, totalMissing: 0 }); },
    tagsEnrichStatus: () => JSON.stringify(mockProgress),
    biliLoginStatus: () => JSON.stringify(mockLogin),
    biliQrLoginStart: () => {}, biliQrLoginCancel: () => {}, biliLogout: () => true,
    syncFavorites: () => { syncCalls.push('sync'); }, syncCancel: () => {},
    syncStatus: () => JSON.stringify({ phase: 'idle', running: false, paused: false, manualPaused: false, checkpointExists: false, folderIndex: 0, folderTotal: 0, videosProcessed: 0, nextRunAt: null, riskCount: 0, retryAttempt: 0, lastError: null, sessionId: null }),
    syncPause: () => {}, syncResume: () => {}, syncStop: () => {}, syncPageAck: () => {}, syncPageFail: () => {}
  };
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('mock桥：有桥时开始可用、APK 提示隐藏', $('#tagEnrichStartBtn').disabled === false && $('#tagEnrichBridgeNote').hidden === true);

  // 钳制：输入 99/1 → 10/20；候选 JSON 与独立推算一致。
  $('#tagEnrichBatchSize').value = '99';
  $('#tagEnrichInterval').value = '1';
  $('#tagEnrichStartBtn').click(); await wait(120);
  const startCall = enrichCalls.find((c) => c.op === 'start');
  check('启动：批大小/间隔钳制为 10/20 并回写输入框',
    startCall?.batch === 10 && startCall?.interval === 20 && $('#tagEnrichBatchSize').value === '10' && $('#tagEnrichInterval').value === '20', startCall);
  check('启动：candidatesJson 为缺 system 标签视频 [{id,bvid}] 升序',
    startCall?.json === JSON.stringify([{ id: 2, bvid: 'BV1enrBbbbbb' }, { id: 3, bvid: 'BV1enrCccccc' }, { id: 5, bvid: 'BV1enrEeeeee' }]), startCall?.json);
  check('启动：phase=running，暂停/停止可见、开始隐藏、输入禁用',
    app.getTagEnrichSnapshot().phase === 'running' && !$('#tagEnrichPauseBtn').hidden && !$('#tagEnrichStopBtn').hidden && $('#tagEnrichStartBtn').hidden && $('#tagEnrichBatchSize').disabled);

  // 批回调（JSON 字符串，与原生契约一致）：v2 绑 2 标签、v3 空。
  const batch1 = {
    results: [{ id: 2, bvid: 'BV1enrBbbbbb', tags: ['官方标签A', '官方标签B'] }],
    emptyIds: [3], skippedIds: [], errors: [],
    progress: Object.assign({}, mockProgress, { phase: 'waiting', processed: 2, total: 3, succeeded: 1, empty: 1, tagsBound: 2, totalMissing: 1, nextRunAt: Date.now() + 25000 })
  };
  Object.assign(mockProgress, batch1.progress);
  window.bilishelfTagsBatch(JSON.stringify(batch1));
  await wait(250);
  let cur = await readCurrent();
  const pA = cur.data.tags.find((t) => t.name === '官方标签A');
  const pB = cur.data.tags.find((t) => t.name === '官方标签B');
  check('批落库：results 绑定为 system 标签＋videoTags 并持久化到 IndexedDB',
    pA?.type === 'system' && pB?.type === 'system' && cur.data.videoTags.some((vt) => vt.videoId === 2 && vt.tagId === pA.id) && cur.data.videoTags.some((vt) => vt.videoId === 2 && vt.tagId === pB.id), { pA, pB });
  check('批落库：emptyIds 记入会话 terminal 集合（快照可见）', JSON.stringify(app.getTagEnrichSnapshot().terminalEmpty) === '[3]', app.getTagEnrichSnapshot().terminalEmpty);
  check('批进度：UI 显示 已处理 2/3 与倒计时', $('#tagEnrichProgress').textContent.includes('2/3') && $('#tagEnrichProgress').textContent.includes('倒计时'), $('#tagEnrichProgress').textContent);
  vErr = null; try { await app.validateData(cur.data); } catch (e) { vErr = String(e?.message || e); }
  check('批落库：整库仍通过 validateData', vErr === null, vErr);

  // 密集两批串行落库：第二批 v5 绑 1 标签，completed。
  const batch2 = {
    results: [{ id: 5, bvid: 'BV1enrEeeeee', tags: ['官方标签C'] }],
    emptyIds: [], skippedIds: [], errors: [],
    progress: Object.assign({}, mockProgress, { phase: 'completed', running: false, processed: 3, total: 3, succeeded: 2, tagsBound: 3, totalMissing: 0, nextRunAt: 0 })
  };
  Object.assign(mockProgress, batch2.progress);
  window.bilishelfTagsBatch(JSON.stringify(batch2));
  window.bilishelfTagsBatch(JSON.stringify({ results: [{ id: 5, bvid: 'BV1enrEeeeee', tags: ['官方标签C'] }], emptyIds: [], skippedIds: [], errors: [], progress: batch2.progress }));
  await wait(350);
  cur = await readCurrent();
  const pC = cur.data.tags.find((t) => t.name === '官方标签C');
  check('密集批：串行落库均持久化，重复批不产生重复标签/关联',
    pC?.type === 'system' && cur.data.tags.filter((t) => t.name === '官方标签C').length === 1 && cur.data.videoTags.filter((vt) => vt.videoId === 5 && vt.tagId === pC.id).length === 1);
  check('完成：phase=completed，开始按钮恢复可见（v3 空标签仍缺 system，候选剩 1）',
    app.getTagEnrichSnapshot().phase === 'completed' && !$('#tagEnrichStartBtn').hidden && $('#tagEnrichCandidateNote').textContent.includes('1'), $('#tagEnrichCandidateNote').textContent);

  // 暂停/继续/停止。
  $('#tagEnrichStartBtn').click(); await wait(100);
  $('#tagEnrichPauseBtn').click(); await wait(100);
  check('暂停：调用原生 pause，phase=paused，继续按钮可见',
    enrichCalls.some((c) => c.op === 'pause') && app.getTagEnrichSnapshot().phase === 'paused' && !$('#tagEnrichResumeBtn').hidden);
  $('#tagEnrichResumeBtn').click(); await wait(100);
  check('继续：调用原生 resume，phase=running', enrichCalls.some((c) => c.op === 'resume') && app.getTagEnrichSnapshot().phase === 'running');
  $('#tagEnrichStopBtn').click(); await wait(100);
  check('停止：调用原生 stop，phase=idle，进度复位、开始恢复',
    enrichCalls.some((c) => c.op === 'stop') && app.getTagEnrichSnapshot().phase === 'idle' && $('#tagEnrichProgress').textContent === '未开始' && !$('#tagEnrichStartBtn').hidden);

  // 同步与富化并行（v1.4.0）：富化运行中点同步 → 富化不停止，同步照常启动。
  $('#tagEnrichStartBtn').click(); await wait(100);
  const stopsBefore = enrichCalls.filter((c) => c.op === 'stop').length;
  $('#syncFavoritesBtn').click(); await wait(150);
  check('同步并行：开始同步不停止富化（phase 仍 running），同步已启动',
    enrichCalls.filter((c) => c.op === 'stop').length === stopsBefore && app.getTagEnrichSnapshot().phase === 'running' && syncCalls.length === 1,
    { stopsBefore, syncCalls, phase: app.getTagEnrichSnapshot().phase });
  window.bilishelfSyncDone('{"ok":false,"error":"测试结束同步"}'); await wait(150);

  // 导入整库替换：运行中富化被停止；替换前入队的旧批结果不写入新库。
  $('#tagEnrichStartBtn').click(); await wait(100);
  // 先 fire 旧批回调（捕获旧代际与旧 record），随即同步发起导入：
  // 导入的同步前缀递增代际，排队中的旧批落库必须被作废。
  window.bilishelfTagsBatch(JSON.stringify({ results: [{ id: 2, bvid: 'BV1enrBbbbbb', tags: ['过期批标签'] }], emptyIds: [], skippedIds: [], errors: [], progress: Object.assign({}, mockProgress, { phase: 'running', processed: 1, total: 3 }) }));
  await app.importJsonText(JSON.stringify(fixture), 'enrich-fixture-2.json');
  await wait(300);
  check('导入互斥：整库替换时富化被停止（phase=idle）', app.getTagEnrichSnapshot().phase === 'idle');
  const afterImport = JSON.stringify((await readCurrent()).data);
  check('过期批守卫：整库替换前入队的旧批结果被丢弃，不污染新库',
    !JSON.parse(afterImport).tags.some((t) => t.name === '过期批标签') && JSON.stringify((await readCurrent()).data) === afterImport);

  // XSS：标签名含 HTML 必须按纯文本落库与渲染。
  window.bilishelfTagsBatch(JSON.stringify({ results: [{ id: 2, bvid: 'BV1enrBbbbbb', tags: ['<img src=x onerror=window.__xss=1>'] }], emptyIds: [], skippedIds: [], errors: [], progress: Object.assign({}, mockProgress, { phase: 'completed', processed: 1, total: 3, totalMissing: 2 }) }));
  await wait(250);
  cur = await readCurrent();
  check('XSS：恶意标签名按纯文本持久化，未创建 img、未执行脚本',
    cur.data.tags.some((t) => t.name === '<img src=x onerror=window.__xss=1>') && !document.querySelector('img[src="x"]') && window.__xss === undefined);

  // 无候选：全部视频有 system 标签 → 开始禁用。
  const allTagged = clone(fixture);
  allTagged.videoTags.push({ id: 3, videoId: 2, tagId: 1 }, { id: 4, videoId: 3, tagId: 1 }, { id: 5, videoId: 5, tagId: 1 });
  await app.importJsonText(JSON.stringify(allTagged), 'enrich-all-tagged.json');
  await wait(150);
  $('#bottomNav [data-nav="settings"]').click(); await wait(100);
  check('无候选：所有视频已有官方标签时开始禁用并提示',
    $('#tagEnrichStartBtn').disabled === true && $('#tagEnrichCandidateNote').textContent.includes('所有视频已有官方标签'), $('#tagEnrichCandidateNote').textContent);
  delete window.BiliShelfNative;

  info.tagsEnrich = { checks: checks.length };
  info.totalChecks = checks.length;
  return { checks, info };
}