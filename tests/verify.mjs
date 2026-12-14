#!/usr/bin/env node
// 阶段3/4 独立验收脚本（零 npm 依赖，只读：不改 HTML、不改导出 JSON、不写结果文件）。
//
// 用法（在任意目录执行均可，路径按本文件所在的项目根解析）：
//   node tests/verify.mjs
//   node tests/verify.mjs [app/bilishelf-viewer.html] [导出.json]
// 环境变量：
//   CHROME  指定 Chromium 系浏览器路径（默认依次尝试 Chrome、Edge 的常见安装位置）
//
// 做法：
//   1. 用 Node 内置 http 模块在 127.0.0.1 的随机空闲端口提供查看器页面与导出 JSON；
//   2. 用随机空闲调试端口 + 独立临时用户目录启动无头 Chrome，经内置 WebSocket 走 CDP；
//   3. 真实导入走页面隐藏的 <input type="file">（DOM.setFileInputFiles），与用户选文件同一条代码路径；
//   4. 每个预期值都由本脚本直接从导出 JSON 独立计算，不取自被测页面；
//   5. 结束时关闭浏览器、删除临时用户目录。封面请求被拦截（不访问外网）。
//   任何一项失败 → 退出码 1；脚本自身/环境故障 → 退出码 2；全部通过 → 退出码 0。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [viewerArg, jsonArg] = process.argv.slice(2);
const viewerPath = resolve(viewerArg || join(ROOT, 'app', 'bilishelf-viewer.html'));
const jsonPath = resolve(jsonArg || join(ROOT, 'data', 'bilishelf-export-2026-12-13T11-57-24-681Z.json'));
const jsonName = jsonPath.split(/[\\/]/).pop();
const PAGE_SIZE = 50;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 规范化 JSON：对象键按字典序、数组保持原序；两边（Node 与页面）用同一规则，再比 SHA-256。
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item) ?? 'null').join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + (canonicalJson(value[k]) ?? 'null')).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const CHROME_CANDIDATES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));

// ---------- 独立预期值：只从导出 JSON 计算 ----------
const DAY = (d) => Date.parse(d + 'T00:00:00.000+08:00');
const DAY_END = (d) => Date.parse(d + 'T23:59:59.999+08:00');
const fmt = (n) => n.toLocaleString('zh-CN');

function buildOracle(data) {
  const videos = data.videos;
  const byId = new Map(videos.map((v) => [v.id, v]));
  const folders = [...data.folders].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id);
  const rowsByFolder = new Map(folders.map((f) => [f.id, []]));
  const memberships = new Map();
  for (const item of data.folderItems) {
    if (!rowsByFolder.has(item.folderId) || !byId.has(item.videoId)) continue;
    rowsByFolder.get(item.folderId).push(item);
    if (!memberships.has(item.videoId)) memberships.set(item.videoId, []);
    memberships.get(item.videoId).push(item);
  }
  const tagById = new Map(data.tags.map((t) => [t.id, t]));
  const tagCount = new Map(data.tags.map((t) => [t.id, 0]));
  const tagsOf = new Map();
  for (const item of data.videoTags) {
    if (!tagById.has(item.tagId) || !byId.has(item.videoId)) continue;
    if (!tagsOf.has(item.videoId)) tagsOf.set(item.videoId, new Set());
    tagsOf.get(item.videoId).add(item.tagId);
    tagCount.set(item.tagId, (tagCount.get(item.tagId) || 0) + 1);
  }
  const hay = (v) => [v.title, v.uploader, v.description, v.bvid].map((x) => String(x ?? '').toLocaleLowerCase()).join('\n');
  const searchCount = (q) => { const needle = q.trim().toLocaleLowerCase(); return videos.filter((v) => hay(v).includes(needle)).length; };
  const tagIdByName = (name) => data.tags.find((t) => t.name === name)?.id;
  const withTags = (names, pred) => {    const ids = names.map(tagIdByName);
    if (ids.some((id) => id === undefined)) return null;
    return videos.filter((v) => ids.every((id) => tagsOf.get(v.id)?.has(id)) && (!pred || pred(v))).length;
  };
  const favOf = (v) => (Number.isFinite(v.favoriteAt) && v.favoriteAt >= 0 ? v.favoriteAt : -1);
  const favTime = (v) => favOf(v);
  const inRange = (t, from, to) => Number.isFinite(t) && t >= 0 && (!from || t >= from) && (!to || t <= to);
  const countDate = (type, from, to, folderId = 'all') => {
    if (folderId === 'all') return videos.filter((v) => inRange(type === 'publish' ? v.publishAt : favTime(v), from ? DAY(from) : null, to ? DAY_END(to) : null)).length;
    return (rowsByFolder.get(folderId) || []).filter((it) => inRange(type === 'publish' ? byId.get(it.videoId).publishAt : it.addedAt, from ? DAY(from) : null, to ? DAY_END(to) : null)).length;
  };
  const rankedTags = [...data.tags].sort((a, b) => (tagCount.get(b.id) || 0) - (tagCount.get(a.id) || 0) || a.name.localeCompare(b.name, 'zh-CN'));
  const invalid = videos.filter((v) => v.isInvalid);
  const titleCount = new Map();
  for (const v of videos) titleCount.set(v.title, (titleCount.get(v.title) || 0) + 1);
  const invalidTitleMode = [...new Set(invalid.map((v) => v.title))].sort((a, b) => (titleCount.get(b) || 0) - (titleCount.get(a) || 0))[0];

  const favVals = videos.map(favTime);
  const pubVals = videos.map((v) => (Number.isFinite(v.publishAt) ? v.publishAt : -1));
  const extreme = (vals, pick) => {
    const value = pick(vals);
    const hits = videos.filter((_, i) => vals[i] === value);
    return { value, unique: hits.length === 1, video: hits[0], size: hits.length };
  };
  const maxFav = extreme(favVals, (a) => Math.max(...a));
  const minFav = extreme(favVals, (a) => Math.min(...a));
  const maxPub = extreme(pubVals, (a) => Math.max(...a));
  const minPub = extreme(pubVals, (a) => Math.min(...a));
  const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

  const orphans = videos.filter((v) => !memberships.has(v.id));
  const twoFolder = videos.find((v) => (memberships.get(v.id) || []).length >= 2 && new Set(memberships.get(v.id).map((m) => m.addedAt)).size > 1);
  const invalidKeptTitle = invalid.find((v) => v.title !== invalidTitleMode);
  const angleTitle = videos.find((v) => /[<>]/.test(v.title));
  const entityDesc = videos.find((v) => /&(amp|lt|gt);/.test(v.description || ''));
  const dupTitle = [...titleCount.entries()].filter(([t, n]) => n === 2 && t !== invalidTitleMode).map(([t]) => t)[0];
  const biggestFolder = folders.map((f) => ({ f, n: rowsByFolder.get(f.id).length })).sort((a, b) => b.n - a.n)[0]?.f;

  return {
    data, videos, folders, rowsByFolder, memberships, tagCount, tagsOf, byId, hay,
    stats: { folders: folders.length, videos: videos.length, tags: data.tags.length, invalid: invalid.length, folderItems: data.folderItems.length, videoTags: data.videoTags.length },
    folderCards: folders.map((f) => ({ name: f.name, count: rowsByFolder.get(f.id).length, invalid: rowsByFolder.get(f.id).filter((it) => byId.get(it.videoId).isInvalid).length, sortOrder: f.sortOrder })),
    distinctInFolders: new Set(data.folderItems.map((it) => it.videoId)).size,
    orphan: orphans[0] || null, orphanCount: orphans.length,
    noFavCount: videos.filter((v) => favTime(v) < 0).length,
    twoFolder, invalidKeptTitle, angleTitle, entityDesc, dupTitle, biggestFolder,
    invalidTitleMode,
    searchCount,
    withTags,
    countDate,
    rankedTags,
    maxFav, minFav, maxPub, minPub, dayOf,
    topTag: rankedTags[0] || null,
    dayAfterMaxFav: dayOf(Math.max(...videos.filter((v) => Number.isFinite(v.favoriteAt)).map((v) => v.favoriteAt)) + 86400e3),
    minPubDay: dayOf(minPub.value), maxFavDay: dayOf(maxFav.value)
  };
}

// 在页面内执行的辅助函数（只做用户级操作与读数，不调用查看器内部实现）。
function pageInit() {
  const $ = (id) => document.getElementById(id);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__calls = { open: [], copy: [], openVideo: [], chooseVideoApp: [], listVideoApps: [], openVideoApp: [], clearDefaultVideoApp: [], clearCache: [], saveCover: [], confirm: 0 };
  window.__confirmAnswer = true;
  window.__bridge = null;
  window.__copyResult = true;
  // v1.2.0 新桥 mock 的可调行为；clearDefaultVideoApp 与原生一致：清除后默认包名为空。
  window.__appCfg = {
    apps: [
      { package: 'tv.danmaku.bili', label: '哔哩哔哩', icon: 'data:image/png;base64,AAAA' },
      { package: 'com.bilibili.app.blue', label: '哔哩哔哩概念版', icon: 'javascript:alert(1)' },
      { package: 'tv.danmaku.bilibilihd', label: '哔哩哔哩HD', icon: '' }
    ],
    defaultPackage: '', launchResult: true, listJson: null, listThrow: false,
    clearCacheResult: true, clearCacheThrow: false
  };
  window.confirm = () => { window.__calls.confirm++; return window.__confirmAnswer !== false; };
  window.open = (url, target, features) => { window.__calls.open.push([String(url), target, features]); return {}; };
  Object.defineProperty(window, 'BiliShelfNative', { configurable: true, get() { return window.__bridge; } });
  const V = {};
  V.snap = () => window.BiliShelfApp.getSnapshot();
  // choose：true=壳提供 chooseVideoApp；false=旧壳没有该方法；'throw'=有方法但调用抛错
  // modern：true=新壳，追加 listVideoApps/openVideoApp/clearDefaultVideoApp/clearCache/saveCover；默认 false 保持旧壳语义
  V.setBridge = (on, choose = true, modern = false) => {
    const bridge = {
      copyText(text) { window.__calls.copy.push(text); if (window.__copyResult === 'throw') throw new Error('stub copy failure'); return window.__copyResult; },
      openVideo(bvid, url) { window.__calls.openVideo.push([bvid, url]); }
    };
    if (choose === true) bridge.chooseVideoApp = (bvid, url) => { window.__calls.chooseVideoApp.push([bvid, url]); };
    if (choose === 'throw') bridge.chooseVideoApp = () => { throw new Error('stub choose failure'); };
    if (modern) {
      bridge.listVideoApps = (bvid, url) => {
        window.__calls.listVideoApps.push([bvid, url]);
        if (window.__appCfg.listThrow) throw new Error('stub list failure');
        return window.__appCfg.listJson !== null ? window.__appCfg.listJson : JSON.stringify({ apps: window.__appCfg.apps, defaultPackage: window.__appCfg.defaultPackage });
      };
      bridge.openVideoApp = (pkg, bvid, url) => { window.__calls.openVideoApp.push([pkg, bvid, url]); return window.__appCfg.launchResult; };
      bridge.clearDefaultVideoApp = () => { window.__calls.clearDefaultVideoApp.push([]); window.__appCfg.defaultPackage = ''; return true; };
      bridge.clearCache = () => { window.__calls.clearCache.push([]); if (window.__appCfg.clearCacheThrow) throw new Error('stub cache failure'); return window.__appCfg.clearCacheResult; };
      bridge.saveCover = (url, bvid) => { window.__calls.saveCover.push([url, bvid]); };
    }
    window.__bridge = on ? bridge : null;
  };
  V.appDrawer = () => ({
    open: !document.getElementById('appDrawer').hidden,
    backdrop: !document.getElementById('appBackdrop').hidden,
    help: document.querySelector('#appDrawer .drawer-help')?.textContent ?? null,
    rows: [...document.querySelectorAll('#appList .app-option')].map((r) => ({
      name: r.querySelector('.app-name')?.textContent ?? null,
      iconSrc: r.querySelector('.app-icon img')?.getAttribute('src') ?? null,
      iconSvg: !!r.querySelector('.app-icon svg[aria-hidden="true"]'),
      badge: r.querySelector('.default-badge')?.textContent ?? null
    })),
    emptyShown: !document.getElementById('appEmpty').hidden,
    clearHidden: document.getElementById('clearDefaultAppBtn').hidden,
    overflow: document.body.style.overflow
  });
  V.closeAppDrawer = () => { if (!document.getElementById('appDrawer').hidden) document.getElementById('cancelAppsBtn').click(); };
  V.settle = async () => {
    let last = null;
    for (let i = 0; i < 150; i++) {
      await pause(100);
      if (!$('loadingOverlay').hidden) { last = null; continue; }
      const s = JSON.stringify(window.BiliShelfApp.getSnapshot());
      if (s === last) return JSON.parse(s);
      last = s;
    }
    throw new Error('页面状态未在限定时间内稳定');
  };
  V.text = (sel) => document.querySelector(sel)?.textContent ?? null;
  V.allText = (sel) => [...document.querySelectorAll(sel)].map((n) => n.textContent);
  V.toast = () => $('toast').textContent;
  V.rows = () => [...document.querySelectorAll('#videoList .video-row')].map((row) => {
    const meta = row.querySelector('.video-meta').textContent;
    const uploader = meta.slice(0, meta.lastIndexOf(' · '));
    return {
      title: row.querySelector('.video-main').getAttribute('aria-label').slice(3, -3),
      uploader, time: meta.slice(uploader.length + 3), meta,
      invalid: row.classList.contains('invalid'), badge: !!row.querySelector('.invalid-badge'),
      placeholder: row.querySelector('.cover-placeholder')?.textContent ?? null
    };
  });
  V.loadAll = async () => {
    for (let i = 0; i < 400; i++) { const b = $('loadMoreBtn'); if (b.hidden) break; b.click(); await pause(15); }
    return V.rows();
  };
  V.nav = (name) => document.querySelector('[data-nav="' + name + '"]').click();
  V.goAll = async () => { V.nav('all'); return V.settle(); };
  V.search = async (q) => { const s = $('searchInput'); s.value = q; s.dispatchEvent(new Event('input', { bubbles: true })); await pause(200); return V.settle(); };
  V.filter = async (invalid, type, from, to) => {
    $('invalidSelect').value = invalid; $('dateTypeSelect').value = type;
    $('dateFromInput').value = from; $('dateToInput').value = to;
    $('filterForm').requestSubmit();
    const toast = V.toast();
    await pause(100);
    return { ...(await V.settle()), toast };
  };
  V.tags = async (names) => {
    $('tagsBtn').click();
    $('clearTagsBtn').click();
    const found = [];
    for (const label of [...document.querySelectorAll('#tagList .tag-option')]) {
      const name = label.querySelector('.tag-name').textContent;
      if (names.includes(name)) { label.querySelector('input').click(); found.push(name); }
    }
    $('applyTagsBtn').click();
    await pause(200);
    return { ...(await V.settle()), found };
  };
  V.tagDrawer = (query) => {
    $('tagsBtn').click();
    const s = $('tagSearchInput'); s.value = query || ''; s.dispatchEvent(new Event('input', { bubbles: true }));
    const list = [...document.querySelectorAll('#tagList .tag-option')].map((l) => l.textContent);
    $('closeTagsBtn').click();
    return list;
  };
  V.folder = async (name) => {
    V.nav('folders'); await V.settle();
    const card = [...document.querySelectorAll('#foldersContent .folder-card')].find((c) => c.querySelector('strong').textContent === name);
    if (!card) throw new Error('未找到收藏夹：' + name);
    card.click();
    return V.settle();
  };
  V.sort = async (value) => { $('sortSelect').value = value; $('sortSelect').dispatchEvent(new Event('change', { bubbles: true })); return V.settle(); };
  V.reset = async () => { $('resetFiltersBtn').click(); return V.settle(); };
  V.openDetail = async (bvid, title) => {
    await V.search(bvid);
    const label = '查看 ' + (title || '') + ' 详情';
    const main = [...document.querySelectorAll('#videoList .video-main')].find((n) => title === undefined || n.getAttribute('aria-label') === label) || document.querySelector('#videoList .video-main');
    if (!main) throw new Error('未找到视频 ' + bvid + '；当前状态：' + JSON.stringify(V.snap()) + '，筛选按钮=' + $('filterBtn').textContent + '，标签按钮=' + $('tagsBtn').textContent);
    main.click();
    return V.settle();
  };
  V.detail = () => {
    const box = $('detailContent');
    const fields = {};
    box.querySelectorAll('dl.fields dd').forEach((dd) => { fields[dd.previousElementSibling.textContent] = dd.textContent; });
    return {
      title: box.querySelector('.detail-title')?.textContent ?? null,
      titleChildTags: box.querySelector('.detail-title') ? [...box.querySelector('.detail-title').childNodes].map((n) => n.nodeName) : [],
      badge: !!box.querySelector('.detail-title .invalid-badge'),
      chips: [...box.querySelectorAll('.tag-chip')].map((c) => c.textContent),
      muted: [...box.querySelectorAll('.muted')].map((n) => n.textContent),
      desc: box.querySelector('.description')?.textContent ?? null,
      descChildElements: box.querySelector('.description')?.children.length ?? -1,
      descWhiteSpace: box.querySelector('.description') ? getComputedStyle(box.querySelector('.description')).whiteSpace : null,
      fields,
      links: [...box.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
      membershipDt: [...(box.querySelector('dl.fields')?.querySelectorAll('dt') || [])].map((d) => d.textContent),
      coverSrc: box.querySelector('.detail-cover img')?.getAttribute('src') ?? null,
      coverDataSrc: box.querySelector('.detail-cover img')?.dataset.src ?? null,
      placeholder: box.querySelector('.detail-cover .cover-placeholder')?.textContent ?? null
    };
  };
  V.click = async (sel, text) => {
    const node = [...document.querySelectorAll(sel)].find((n) => text === undefined || n.textContent === text);
    if (!node) throw new Error('未找到可点击元素 ' + sel + ' ' + (text || ''));
    node.click();
    return node;
  };
  V.settings = async () => { V.nav('settings'); await V.settle(); return $('settingsContent').innerText; };
  V.restoreButtonDisabled = () => [...document.querySelectorAll('#settingsContent button')].find((b) => b.textContent === '恢复此备份')?.disabled ?? null;
  V.idbKeys = () => new Promise((res, rej) => {
    const req = indexedDB.open('BiliShelfViewer');
    req.onsuccess = () => { const g = req.result.transaction('kv').objectStore('kv').getAllKeys(); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); };
    req.onerror = () => rej(req.error);
  });
  // 读取某条记录的 data，做规范化（对象键排序、数组保持原序）后求 SHA-256，供与原始 JSON 逐字段比较。
  V.storedDigest = (key) => new Promise((res, rej) => {
    const canonical = (value) => {
      if (Array.isArray(value)) return '[' + value.map((item) => canonical(item) ?? 'null').join(',') + ']';
      if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + (canonical(value[k]) ?? 'null')).join(',') + '}';
      return JSON.stringify(value) ?? 'null';
    };
    const req = indexedDB.open('BiliShelfViewer');
    req.onerror = () => rej(req.error);
    req.onsuccess = () => {
      const g = req.result.transaction('kv').objectStore('kv').get(key);
      g.onerror = () => rej(g.error);
      g.onsuccess = async () => {
        try {
          const record = g.result;
          if (!record || typeof record.data !== 'object' || record.data === null) { res(null); return; }
          const text = canonical(record.data);
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
          res({
            hash: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
            length: text.length,
            fileName: record.fileName,
            counts: Object.keys(record.data).map((k) => k + '=' + (Array.isArray(record.data[k]) ? record.data[k].length : typeof record.data[k])).join(' ')
          });
        } catch (error) { rej(error); }
      };
    };
  });
  V.importUrl = async (url, name) => {
    const text = await (await fetch(url)).text();
    await window.BiliShelfApp.importJsonText(text, name);
    await pause(100);
    return V.settle();
  };
  V.foldersView = async () => { V.nav('folders'); await V.settle(); return {
    hero: document.querySelector('#foldersContent .hero')?.innerText ?? '',
    head: document.querySelector('#foldersContent .section-head span')?.textContent ?? null,
    cards: [...document.querySelectorAll('#foldersContent .folder-card')].map((c) => ({ name: c.querySelector('strong').textContent, small: c.querySelector('small').textContent })),
    allCard: document.querySelector('#foldersContent .all-card')?.textContent ?? null,
    empty: $('foldersContent').innerText.includes('还没有收藏数据'),
    stats: [...document.querySelectorAll('#foldersContent .hero .stat')].map((s) => [s.querySelector('strong').textContent, s.querySelector('span').textContent]),
    elementCount: document.querySelectorAll('#foldersContent *').length
  }; };
  window.__v = V;
  return true;
}

// ---------- 主流程 ----------
let passed = 0, failed = 0, skipped = 0;
let debugState = null; // 设为 VERIFY_DEBUG=1 时，每项检查后打印页面状态
let cleanPage = null; // 每项检查后在页面里清空搜索、筛选、标签
const failures = [];
const pageErrors = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    if (detail === false) { skipped++; console.log('SKIP  ' + name + '  （当前导出数据不含该用例）'); }
    else { passed++; console.log('PASS  ' + name); }
  } catch (error) {
    failed++; failures.push(name);
    console.log('FAIL  ' + name + '\n        ' + String(error?.message || error).split('\n').join('\n        '));
  } finally {
    // 每项检查后清空搜索/筛选/标签，避免上一项的残留影响下一项。
    try { if (cleanPage) await cleanPage(); } catch (error) { if (process.env.VERIFY_DEBUG) console.log('      [清理失败] ' + (error?.message || error)); }
    if (process.env.VERIFY_DEBUG && debugState) console.log('      [清理后状态] ' + JSON.stringify(await debugState()));
  }
}
const expect = (cond, message) => { if (!cond) throw new Error(message); };
const brief = (value) => { const text = typeof value === 'string' ? value : JSON.stringify(value); return text.length > 220 ? text.slice(0, 220) + '…（共 ' + text.length + ' 字符）' : text; };
const eq = (actual, expected, label) => expect(actual === expected, `${label}：期望 ${brief(expected)}，实际 ${brief(actual)}`);
const includes = (haystack, needle, label) => expect(String(haystack).includes(needle), `${label}：应包含 ${JSON.stringify(needle)}，实际 ${brief(haystack)}`);
const notIncludes = (haystack, needle, label) => expect(!String(haystack).includes(needle), `${label}：不应包含 ${JSON.stringify(needle)}，实际 ${brief(haystack)}`);

let server, chrome, profile, ws;
const timer = setTimeout(() => { console.error('总超时（10 分钟），中止。'); finish(2); }, 10 * 60 * 1000);

async function finish(code) {
  clearTimeout(timer);
  try { if (ws && ws.readyState === 1) await new Promise((r) => { ws.onclose = r; ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); setTimeout(r, 1500); }); } catch { /* 忽略 */ }
  try { chrome?.kill(); } catch { /* 忽略 */ }
  if (chrome) await Promise.race([new Promise((r) => chrome.once('exit', r)), sleep(4000)]);
  try { server?.close(); } catch { /* 忽略 */ }
  for (let i = 0; i < 20 && profile && existsSync(profile); i++) { try { rmSync(profile, { recursive: true, force: true }); } catch { await sleep(300); } }
  if (profile && existsSync(profile)) console.log('注意：临时浏览器目录未能删除：' + profile);
  process.exit(code);
}

async function main() {
  if (!chromePath) throw new Error('未找到 Chrome/Edge，可用环境变量 CHROME 指定路径');
  if (!existsSync(viewerPath)) throw new Error('找不到查看器文件：' + viewerPath);
  if (!existsSync(jsonPath)) throw new Error('找不到导出 JSON：' + jsonPath);
  const realText = readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, '');
  const real = JSON.parse(realText);
  const canonicalReal = canonicalJson(real);
  const O = buildOracle(real);

  // 内存中的改写副本（不落盘）
  const clone = () => JSON.parse(realText);
  const libB = clone(); libB.meta.source = 'verify-lib-b'; libB.meta.exportedAtText = 'VERIFY-B';
  const badVersion = clone(); badVersion.meta.version = 'v2';
  const badDangling = clone(); badDangling.folderItems.push({ id: 2147483000, folderId: badDangling.folders[0].id, videoId: 2147483000, addedAt: 0, addedAtText: '' });
  const libs = new Map([
    ['/lib/real.json', realText], ['/lib/b.json', JSON.stringify(libB)],
    ['/lib/bad-version.json', JSON.stringify(badVersion)], ['/lib/bad-array.json', '[]'],
    ['/lib/bad-dangling.json', JSON.stringify(badDangling)], ['/lib/bad-syntax.json', '{"meta":']
  ]);
  const xss = clone();
  const xVideo = xss.videos.find((v) => real.folderItems.some((it) => it.videoId === v.id) && real.videoTags.some((it) => it.videoId === v.id)) || xss.videos[0];
  const XSS_TITLE = '<img src=x onerror="window.__xss=1">';
  const XSS_DESC = '<script>window.__xss=1</script>\n<a href="javascript:alert(1)">x</a> &amp; <b>bold</b>';
  const XSS_TAG = '<svg onload=window.__xss=2>';
  const XSS_FOLDER = '<img src=x onerror=window.__xss=3>';
  const XSS_UPLOADER = '<b>uploader</b>';
  Object.assign(xVideo, { title: XSS_TITLE, description: XSS_DESC, uploader: XSS_UPLOADER, coverUrl: 'javascript:alert(1)', bvidUrl: 'javascript:alert(1)', uploaderSpaceUrl: 'javascript:alert(1)', isInvalid: false });
  const xssTagId = Math.max(...xss.tags.map((t) => t.id)) + 1;
  xss.tags.push({ id: xssTagId, name: XSS_TAG, type: 'custom', createdAt: 0, archivedAt: null });
  xss.videoTags.push({ id: Math.max(...xss.videoTags.map((t) => t.id)) + 1, videoId: xVideo.id, tagId: xssTagId });
  const xssFolder = [...xss.folders].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)[0];
  xssFolder.name = XSS_FOLDER;
  const xssFolderId = xssFolder.id;
  xss.meta.source = 'verify-lib-xss';
  libs.set('/lib/xss.json', JSON.stringify(xss));

  // 临时 HTTP 服务：端口由系统分配，避免冲突
  const html = readFileSync(viewerPath, 'utf8');
  libs.set('/viewer.html', html);
  server = createHttpServer((req, res) => {
    const path = decodeURIComponent((req.url || '/').split('?')[0]);
    const body = libs.get(path);
    if (body === undefined) { res.statusCode = 404; res.end('not found'); return; }
    res.setHeader('Content-Type', path.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;

  // 调试端口：先向系统申请一个空闲端口再交给浏览器
  const debugPort = await new Promise((r, j) => { const s = createNetServer(); s.once('error', j); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  profile = mkdtempSync(join(tmpdir(), 'bilishelf-verify-'));
  chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });

  let targets = [];
  for (let i = 0; i < 80 && !targets.length; i++) {
    try { targets = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); } catch { /* 等待浏览器启动 */ }
    if (!targets.length) await sleep(250);
  }
  if (!targets.length) throw new Error('浏览器调试端口未就绪');
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (body, ...args) => {
    const res = await send('Runtime.evaluate', { expression: '(async () => { ' + body + ' })()', awaitPromise: true, returnByValue: true });
    if (res.error) throw new Error('CDP 错误：' + JSON.stringify(res.error));
    if (res.result.exceptionDetails) throw new Error('页面脚本异常：' + (res.result.exceptionDetails.exception?.description || res.result.exceptionDetails.text));
    return res.result.result.value;
  };
  // 以分号结尾的是多条语句，直接执行；其余按表达式求值。
  const V = (expr) => (expr.trimEnd().endsWith(';') ? run(expr) : run('return await (' + expr + ');'));
  const openPage = async () => {
    await send('Page.navigate', { url: base + '/viewer.html' });
    await run('for (let i = 0; i < 100 && !(window.BiliShelfApp && document.getElementById("loadingOverlay").hidden); i++) await new Promise((r) => setTimeout(r, 100)); if (!window.BiliShelfApp) throw new Error("查看器未完成初始化"); return true;');
  };

  await send('Page.enable');
  await send('Runtime.enable');
  debugState = () => V('__v.snap()');
  cleanPage = () => run('if (window.__v && window.BiliShelfApp.getSnapshot().hasData) { window.__v.reset(); }');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*hdslb.com*'] });
  await openPage();
  await run('return (' + pageInit.toString() + ')();');
  const stat = O.stats;
  const f = fmt;

  console.log('查看器：' + viewerPath + '\n导出 JSON：' + jsonPath + `（视频 ${f(stat.videos)} / 入夹 ${f(stat.folderItems)} / 标签 ${f(stat.tags)} / 失效 ${f(stat.invalid)}）\n浏览器：` + chromePath + '\n');

  // ===== 一、导入与持久化 =====
  await check('导入前：无数据、无备份、无存储错误', async () => {
    const s = await V('__v.snap()');
    expect(!s.hasData && !s.hasBackup, '初始不应有数据或备份');
    const view = await V('__v.foldersView()');
    expect(view.empty, '应显示“还没有收藏数据”引导');
    expect(await V('document.getElementById("storageError").hidden'), '不应出现存储错误提示');
  });
  await check('通过文件输入框导入真实 JSON 后显示导入统计', async () => {
    const doc = await send('DOM.getDocument', { depth: 1 });
    const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
    await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: [jsonPath] });
    const s = await V('__v.settle()');
    expect(s.hasData, '导入后应有数据');
    const view = await V('__v.foldersView()');
    const stats = Object.fromEntries(view.stats.map(([v, k]) => [k, v]));
    eq(stats['收藏夹'], f(stat.folders), '收藏夹数'); eq(stats['视频'], f(stat.videos), '视频数');
    eq(stats['标签'], f(stat.tags), '标签数'); eq(stats['失效'], f(stat.invalid), '失效数');
    eq(view.head, `${f(stat.folders)} 个 · ${f(stat.folderItems)} 条入夹记录`, '入夹记录标题');
    includes(view.hero, real.meta.exportedAtText, '导出时间'); includes(view.hero, real.meta.source, '来源');
    includes(view.allCard, `${f(stat.videos)} 条`, '全部视频入口');
  });
  await check('首次导入：仅有 current，无备份，提示与实际一致', async () => {
    eq(JSON.stringify(await V('__v.idbKeys()')), JSON.stringify(['current']), 'IndexedDB 键');
    const text = await V('__v.settings()');
    includes(text, '暂无备份', '备份卡片');
    eq(await V('__v.restoreButtonDisabled()'), true, '恢复按钮应禁用');
    notIncludes(await V('__v.toast()'), '已保留备份', '首次导入的提示');
  });
  await check('刷新页面后数据仍在（IndexedDB 持久化）', async () => {
    await send('Page.reload');
    await run('for (let i = 0; i < 200 && !(window.BiliShelfApp && document.getElementById("loadingOverlay").hidden && window.BiliShelfApp.getSnapshot().hasData); i++) await new Promise((r) => setTimeout(r, 100)); return true;');
    await run('return (' + pageInit.toString() + ')();');
    const s = await V('__v.snap()');
    expect(s.hasData, '刷新后数据应保留');
    expect(await V('document.getElementById("storageError").hidden'), '刷新后不应出现存储错误');
    const view = await V('__v.foldersView()');
    eq(view.head, `${f(stat.folders)} 个 · ${f(stat.folderItems)} 条入夹记录`, '刷新后的入夹记录');
  });
  await check('刷新后 IndexedDB 中的 current.data 与原始导出 JSON 完全一致（规范化 JSON 的 SHA-256）', async () => {
    const stored = await V('__v.storedDigest("current")');
    eq(stored.fileName, jsonName, '导入时记录的文件名');
    eq(stored.length, canonicalReal.length, '规范化 JSON 长度');
    eq(stored.hash, sha256(canonicalReal), 'SHA-256');
    const counts = (obj) => Object.keys(obj).map((k) => k + '=' + (Array.isArray(obj[k]) ? obj[k].length : typeof obj[k])).join(' ');
    eq(stored.counts, counts(real), '各表记录数');
    console.log('      顶层键与记录数：' + stored.counts);
    console.log('      规范化 JSON ' + stored.length + ' 字符，SHA-256 ' + stored.hash);
  });

  // ===== 二、收藏夹与 4085/4100/172 =====
  await check('收藏夹按 sortOrder 排列且条目数、合计正确', async () => {
    const view = await V('__v.foldersView()');
    eq(view.cards.map((c) => c.name).join('|'), O.folderCards.map((c) => c.name).join('|'), '收藏夹顺序');
    for (let i = 0; i < O.folderCards.length; i++) {
      eq(view.cards[i].small, `${f(O.folderCards[i].count)} 条 · sortOrder ${String(O.folderCards[i].sortOrder)}`, `收藏夹「${O.folderCards[i].name}」条目`);
    }
    const total = O.folderCards.reduce((sum, c) => sum + c.count, 0);
    eq(total, stat.folderItems, '各夹条目合计应等于入夹关联数');
    expect(stat.videos >= O.distinctInFolders, '入夹视频数不应超过视频总数');
  });
  await check('最大收藏夹：列表条数、逐行时间降序、内容与导出一致', async () => {
    const target = O.biggestFolder;
    const s = await V(`__v.folder(${JSON.stringify(target.name)})`);
    const expected = O.rowsByFolder.get(target.id);
    eq(s.resultCount, expected.length, '结果数');
    const rows = await V('__v.loadAll()');
    eq(rows.length, expected.length, '渲染行数');
    const key = (title, uploader) => title + '\u0000' + uploader;
    eq(JSON.stringify(rows.map((r) => key(r.title, r.uploader)).sort()), JSON.stringify(expected.map((it) => key(O.byId.get(it.videoId).title, O.byId.get(it.videoId).uploader)).sort()), '列表内容（标题+UP 多重集合）');
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1].time >= rows[i].time, `第 ${i} 行时间逆序：${rows[i - 1].time} → ${rows[i].time}`);
    eq(await V('__v.text("#pageTitle")'), target.name, '页面标题');
    includes(rows[0].meta, ' · ' + expected.map((it) => it.addedAtText).sort().slice(-1)[0], '首行应为最新收藏时间');
  });
  await check('全部视频：总数、首批 50 条、翻到底不丢不重', async () => {
    const s = await V('__v.goAll()');
    eq(s.resultCount, stat.videos, '结果数'); eq(s.renderedCount, Math.min(PAGE_SIZE, stat.videos), '首批渲染数');
    eq(await V('__v.text("#batchHint")'), `已显示 ${f(Math.min(PAGE_SIZE, stat.videos))} 条`, '已显示提示');
    const rows = await V('__v.loadAll()');
    eq(rows.length, stat.videos, '全部加载后的行数');
    eq(await V('__v.text("#listEnd")'), `已显示全部 ${f(stat.videos)} 条`, '列表结尾');
    eq(await V('document.getElementById("loadMoreBtn").hidden'), true, '加载更多按钮应隐藏');
    const key = (title, uploader) => title + '\u0000' + uploader;
    eq(JSON.stringify(rows.map((r) => key(r.title, r.uploader)).sort()), JSON.stringify(O.videos.map((v) => key(v.title, v.uploader)).sort()), '全部视频内容（标题+UP 多重集合）');
    eq(rows.filter((r) => r.time === '未知').length, O.noFavCount, '收藏时间未知（无收藏时间）的行数');
    for (let i = 1; i < rows.length; i++) {
      const known = (t) => t !== '未知';
      if (known(rows[i - 1].time) && known(rows[i].time)) expect(rows[i - 1].time >= rows[i].time, `默认排序第 ${i} 行时间逆序：${rows[i - 1].time} → ${rows[i].time}`);
      expect(!(known(rows[i - 1].time) === false && known(rows[i].time)), `收藏时间未知的视频只能排在末尾（第 ${i} 行）`);
    }
  });
  await check('全部视频：失效徽标数量正确，列表与详情一致', async () => {
    await V('__v.goAll()');
    await V('__v.loadAll()');
    const rows = await V('__v.rows()');
    eq(rows.filter((r) => r.badge && r.invalid).length, stat.invalid, '失效行数');
    expect(rows.every((r) => r.badge === r.invalid), '失效样式与徽标应同时出现');
    expect(rows.every((r) => r.placeholder !== null), '每行应有封面占位');
    if (!O.invalidKeptTitle) return false;
    const s = await V(`__v.openDetail(${JSON.stringify(O.invalidKeptTitle.bvid)})`);
    expect(s.view === 'detail', '应进入详情');
    const d = await V('__v.detail()');
    expect(d.badge, '失效视频详情应有“已失效”徽标');
    eq(d.title, O.invalidKeptTitle.title + '已失效', '详情标题（原标题 + 徽标文字）');
  });
  await check('封面仅允许 https 的 hdslb.com，失败时显示占位', async () => {
    await V('__v.goAll()');
    await sleep(800); // 等首屏封面的加载失败回调
    const rows = await V('__v.rows()');
    expect(rows.some((r) => r.placeholder === '封面不可用' || r.placeholder === '视频已失效'), '应出现封面失败占位');
    const bad = await V('[...document.querySelectorAll("#videoList img")].filter((i) => { const s = i.getAttribute("src"); return s && !(s.startsWith("https://") && /(^|\\.)hdslb\\.com$/.test(new URL(s).hostname)); }).length');
    eq(bad, 0, '非 hdslb 的封面地址数');
  });
  await check('搜索：不区分大小写，标题/UP/简介/BV 号均可命中', async () => {
    const first = O.videos[0];
    const cases = [
      [first.bvid, O.searchCount(first.bvid)], [first.bvid.toLowerCase(), O.searchCount(first.bvid.toLowerCase())],
      [first.uploader, O.searchCount(first.uploader)], [first.uploader.toUpperCase(), O.searchCount(first.uploader.toUpperCase())],
      [O.invalidTitleMode, O.searchCount(O.invalidTitleMode)]
    ].filter(([q]) => q && q.trim());
    const descHit = O.videos.find((v) => (v.description || '').length > 12 && !v.title.includes(v.description.slice(0, 12)));
    const descLine = String(descHit?.description || '').split(/\r?\n/).find((line) => line.trim().length > 12);
    if (descLine) cases.push([descLine.slice(0, 12), O.searchCount(descLine.slice(0, 12))]);
    cases.push(['zzqq-不存在的关键词-9917', 0]);
    for (const [q, expected] of cases) {
      const s = await V(`__v.search(${JSON.stringify(q)})`);
      eq(s.resultCount, expected, `搜索「${q}」`);
      if (expected === 0) expect(await V('!document.getElementById("videoEmpty").hidden'), '无结果时应显示空状态');
    }
    const s = await V(`__v.search(${JSON.stringify(first.bvid)})`);
    eq(s.renderedCount, 1, '单条结果应渲染 1 行');
    const rows = await V('__v.rows()');
    eq(rows[0].title, first.title, '搜索结果标题');
    await V('__v.reset()');
  });
  await check('同名视频不去重', async () => {
    if (!O.dupTitle) return false;
    const s = await V(`__v.search(${JSON.stringify(O.dupTitle)})`);
    eq(s.resultCount, 2, '同名视频应得 2 条');
    eq((await V('__v.rows()')).filter((r) => r.title === O.dupTitle).length, 2, '渲染的同名行数');
    await V('__v.reset()');
  });
  await check('失效筛选：仅看失效 / 隐藏失效', async () => {
    eq((await V('__v.filter("invalid", "favorite", "", "")')).resultCount, stat.invalid, '仅看失效');
    eq((await V('__v.reset(), __v.filter("valid", "favorite", "", "")')).resultCount, stat.videos - stat.invalid, '隐藏失效');
    const inFolder = O.folderCards.reduce((a, c) => Math.max(a, c.invalid), 0);
    if (inFolder) {
      const target = O.folderCards.find((c) => c.invalid === inFolder);
      await V('__v.reset()');
      await V(`__v.folder(${JSON.stringify(target.name)})`);
      eq((await V('__v.filter("invalid", "favorite", "", "")')).resultCount, inFolder, `收藏夹「${target.name}」仅看失效`);
    }
    await V('__v.reset()');
  });
  await check('标签抽屉：总数、按使用次数排序、标签名搜索', async () => {
    const list = await V('__v.tagDrawer("")');
    eq(list.length, stat.tags, '标签选项数');
    const top = O.rankedTags.slice(0, 5).map((t) => t.name + f(O.tagCount.get(t.id)) + ' 次');
    eq(JSON.stringify(list.slice(0, 5)), JSON.stringify(top), '使用次数前五');
    const probe = O.topTag.name.slice(0, 3).toLowerCase();
    const hits = O.rankedTags.filter((t) => t.name.toLowerCase().includes(probe)).length;
    eq((await V(`__v.tagDrawer(${JSON.stringify(probe)})`)).length, hits, `标签名搜索「${probe}」`);
    eq((await V('__v.tagDrawer("zzqq-不存在的标签-9917")')).length, 0, '无匹配标签');
  });
  await check('标签 AND 交集（多选必须同时包含）', async () => {
    const names = O.rankedTags.slice(0, 3).map((t) => t.name);
    const combos = [[names[0]], [names[1]], [names[0], names[1]], names];
    let disjoint = null;
    outer: for (let i = 0; i < Math.min(40, O.rankedTags.length); i++) for (let j = i + 1; j < Math.min(40, O.rankedTags.length); j++) {
      if (O.withTags([O.rankedTags[i].name, O.rankedTags[j].name]) === 0) { disjoint = [O.rankedTags[i].name, O.rankedTags[j].name]; break outer; }
    }
    for (const combo of combos) {
      const r = await V(`__v.tags(${JSON.stringify(combo)})`);
      expect(r.found.length === combo.length, '应勾选全部标签：' + combo.join(' ∧ '));
      eq(r.resultCount, O.withTags(combo), combo.join(' ∧ '));
      eq(await V('__v.text("#tagsBtn")'), `标签 ${combo.length}`, '标签按钮计数');
    }
    if (disjoint) {
      const r = await V(`__v.tags(${JSON.stringify(disjoint)})`);
      eq(r.resultCount, 0, disjoint.join(' ∧ ') + '（无交集）');
      expect(await V('!document.getElementById("videoEmpty").hidden'), '无交集时应显示空状态');
    }
    eq((await V(`__v.tags(${JSON.stringify([names[0]])})`)).resultCount, O.tagCount.get(O.topTag.id), '重新只选一个标签');
    const valid = await V('__v.filter("valid", "favorite", "", "")');
    eq(valid.resultCount, O.withTags([names[0]], (v) => !v.isInvalid), '标签 ∧ 隐藏失效');
    await V('__v.reset()');
  });
  await check('标签筛选在收藏夹范围内生效', async () => {
    const target = O.biggestFolder; const tag = O.topTag;
    const expected = O.rowsByFolder.get(target.id).filter((it) => O.tagsOf.get(it.videoId)?.has(tag.id)).length;
    await V(`__v.folder(${JSON.stringify(target.name)})`);
    eq((await V(`__v.tags(${JSON.stringify([tag.name])})`)).resultCount, expected, `「${target.name}」内含标签「${tag.name}」`);
    await V('__v.reset()');
  });
  await check('日期范围：发布/收藏二选一，UTC+8，起止日均包含', async () => {
    await V('__v.goAll()');
    const minFavDay = O.dayOf(Math.min(...O.videos.filter((v) => Number.isFinite(v.favoriteAt)).map((v) => v.favoriteAt)));
    const cases = [
      ['favorite', O.maxFavDay, '', O.countDate('favorite', O.maxFavDay, '')],
      ['favorite', O.maxFavDay, O.maxFavDay, O.countDate('favorite', O.maxFavDay, O.maxFavDay)],
      ['favorite', minFavDay, minFavDay, O.countDate('favorite', minFavDay, minFavDay)],
      ['favorite', O.dayAfterMaxFav, '', 0],
      ['favorite', minFavDay, O.maxFavDay, O.countDate('favorite', minFavDay, O.maxFavDay)],
      ['publish', O.minPubDay, O.minPubDay, O.countDate('publish', O.minPubDay, O.minPubDay)],
      ['publish', '', O.minPubDay, O.countDate('publish', '', O.minPubDay)],
      ['publish', O.maxFavDay, O.maxFavDay, O.countDate('publish', O.maxFavDay, O.maxFavDay)]
    ];
    for (const [type, from, to, expected] of cases) {
      const s = await V(`__v.filter("all", ${JSON.stringify(type)}, ${JSON.stringify(from)}, ${JSON.stringify(to)})`);
      eq(s.resultCount, expected, `${type === 'publish' ? '发布' : '收藏'}时间 ${from || '…'} ~ ${to || '…'}`);
    }
    await V('__v.reset()');
    const before = (await V('__v.filter("all", "favorite", "2026-12-31", "2020-01-01")'));
    includes(before.toast, '开始日期不能晚于结束日期', '提示');
    eq(before.resultCount, stat.videos, '非法日期范围不应改变结果');
    eq(await V('document.getElementById("filterBtn").textContent'), '筛选', '筛选按钮计数不应增加');
    await V('__v.reset()');
  });
  await check('日期 + 关键词 + 标签可组合', async () => {
    const tag = O.topTag; const probe = O.dayOf(O.maxPub.value - 365 * 86400e3);
    const q = O.videos.find((v) => O.tagsOf.get(v.id)?.has(tag.id))?.title.slice(0, 6) || null;
    const expected = O.withTags([tag.name], (v) => Number.isFinite(v.publishAt) && v.publishAt >= DAY(probe) && (!q || [v.title, v.uploader, v.description, v.bvid].some((x) => String(x ?? '').toLowerCase().includes(q.toLowerCase()))));
    await V('__v.goAll()');
    await V(`__v.tags(${JSON.stringify([tag.name])})`);
    await V(`__v.filter("all", "publish", ${JSON.stringify(probe)}, "")`);
    const s = q ? await V(`__v.search(${JSON.stringify(q)})`) : await V('__v.snap()');
    eq(s.resultCount, expected, '标签 ∧ 发布时间' + (q ? ' ∧ 关键词' : ''));
    expect(String(await V('__v.text("#filterBtn")')).startsWith('筛选 '), '筛选按钮应显示条件数');
    eq(await V('__v.text("#tagsBtn")'), '标签 1', '标签按钮');
    await V('__v.reset()');
  });
  await check('排序：收藏/发布时间的升序降序首尾正确', async () => {
    await V('__v.goAll()');
    const head = async (sort) => (await V(`__v.sort(${JSON.stringify(sort)})`), (await V('__v.rows()'))[0]);
    let r = await head('favorite-desc');
    includes(r.meta, ' · ' + O.maxFav.video.favoriteAtText, '收藏时间↓ 首行');
    if (O.maxFav.unique) eq(r.title, O.maxFav.video.title, '收藏时间↓ 首行标题');
    r = await head('favorite-asc');
    if (O.orphan) { eq(r.title, O.orphan.title, '收藏时间↑ 首行应为无收藏时间的视频'); includes(r.meta, ' · 未知', '收藏时间↑ 首行时间'); }
    const rest = (await V('__v.rows()')).slice(O.noFavCount);
    includes(rest[0].meta, ' · ' + O.minFav.video.favoriteAtText, '收藏时间↑ 首个有收藏时间的行');
    r = await head('publish-desc');
    if (O.maxPub.unique) eq(r.title, O.maxPub.video.title, '发布时间↓ 首行');
    r = await head('publish-asc');
    if (O.minPub.unique) eq(r.title, O.minPub.video.title, '发布时间↑ 首行');
    for (const sort of ['favorite-desc', 'favorite-asc', 'publish-desc', 'publish-asc', 'title-asc']) {
      const s = await V(`__v.sort(${JSON.stringify(sort)})`);
      eq(s.resultCount, stat.videos, `排序 ${sort} 不应改变结果数`);
    }
    const ordered = await V('(() => { const t = __v.rows().map((r) => r.title); for (let i = 1; i < t.length; i++) { if (t[i - 1].localeCompare(t[i], "zh-CN", { numeric: true, sensitivity: "base" }) > 0) return i; } return -1; })()');
    eq(ordered, -1, '标题 A–Z 首页应非降序');
    const sortedTitles = [...O.videos].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' }) || a.bvid.localeCompare(b.bvid));
    eq((await V('__v.rows()'))[0].title, sortedTitles[0].title, '标题排序首行');
    await V('__v.sort("favorite-desc")');
  });
  await check('孤儿视频：只在“全部视频”，不在任何收藏夹', async () => {
    if (!O.orphan) return false;
    const bv = O.orphan.bvid;
    const rowsAll = async () => { await V('__v.goAll()'); return V('__v.loadAll()'); };
    await rowsAll();
    eq((await V('__v.rows()')).filter((x) => x.title === O.orphan.title).length, O.videos.filter((v) => v.title === O.orphan.title).length, '全部视频中出现次数');
    await V('__v.sort("favorite-desc")');
    const last = (await V('__v.loadAll()')).slice(-1)[0];
    eq(last.title, O.orphan.title, '收藏时间↓ 末行'); includes(last.meta, ' · 未知', '末行收藏时间');
    await V('__v.reset()');
    await V('__v.goAll()');
    await V(`__v.openDetail(${JSON.stringify(bv)})`);
    const d = await V('__v.detail()');
    includes(d.muted.join('|'), '未加入任何收藏夹', '详情归属说明');
    eq(d.fields.favoriteAt, 'null', 'favoriteAt'); eq(d.fields.favoriteAtText, '', 'favoriteAtText'); eq(String(d.fields.folderCount), '0', 'folderCount');
    for (const card of O.folderCards) {
      await V(`__v.folder(${JSON.stringify(card.name)})`);
      eq((await V(`__v.search(${JSON.stringify(bv)})`)).resultCount, 0, `收藏夹「${card.name}」内不应出现孤儿`);
    }
    await V('__v.reset()');
    await V('__v.goAll()');
    eq((await V('__v.filter("all", "favorite", "2000-01-01", "")')).resultCount, stat.videos - O.noFavCount, '按收藏时间筛选应排除无收藏时间的视频');
    await V('__v.reset()');
  });
  await check('同一视频在两个收藏夹：各出现一次，全部视频只一次，详情列出两条', async () => {
    if (!O.twoFolder) return false;
    const v = O.twoFolder; const items = O.memberships.get(v.id);
    await V('__v.goAll()');
    // BV 号也可能被其它视频的简介提到，所以结果数按实际文本命中计算，但视频本身只应有一行。
    eq((await V(`__v.search(${JSON.stringify(v.bvid)})`)).resultCount, O.searchCount(v.bvid), '全部视频搜索该 BV 号');
    eq((await V('__v.rows()')).filter((r) => r.title === v.title && r.uploader === v.uploader).length, 1, '全部视频中该视频只出现一次');
    await V('__v.reset()');
    for (const it of items) {
      const name = O.folders.find((x) => x.id === it.folderId).name;
      await V(`__v.folder(${JSON.stringify(name)})`);
      const s = await V(`__v.search(${JSON.stringify(v.bvid)})`);
      eq(s.resultCount, (O.rowsByFolder.get(it.folderId) || []).filter((row) => O.hay(O.byId.get(row.videoId)).includes(v.bvid.toLowerCase())).length, `收藏夹「${name}」`);
      const row = (await V('__v.rows()')).find((r) => r.title === v.title);
      expect(row, `「${name}」内应有该视频`);
      includes(row.meta, it.addedAtText, `「${name}」内收藏时间`);
      await V('__v.reset()');
    }
    await V(`__v.openDetail(${JSON.stringify(v.bvid)}, ${JSON.stringify(v.title)})`);
    const d = await V('__v.detail()');
    // 详情里的收藏夹顺序取决于关联顺序，这里只比较集合。
    const gotLabels = d.membershipDt.slice().sort();
    const expectLabels = items.map((it) => O.folders.find((x) => x.id === it.folderId).name).sort();
    eq(JSON.stringify(gotLabels), JSON.stringify(expectLabels), '详情应列出全部所属收藏夹');
    await V('__v.goAll()'); await V('__v.reset()');
  });
  await check('详情页标签 chip：点击后清除其它条件并在全部视频中反查该标签', async () => {
    const video = O.videos.find((x) => O.tagsOf.get(x.id)?.size > 0);
    const tagId = [...O.tagsOf.get(video.id)][0];
    const tag = real.tags.find((t) => t.id === tagId);
    await V('__v.goAll()');
    // 经搜索进入详情，关键词处于残留状态，点击 chip 后应被清除。
    await V(`__v.openDetail(${JSON.stringify(video.bvid)}, ${JSON.stringify(video.title)})`);
    const r = await V(`(async () => { __v.click("#detailContent .tag-chip", ${JSON.stringify(tag.name)}); await new Promise((resolve) => setTimeout(resolve, 300)); return { snap: __v.snap(), tagsBtn: __v.text("#tagsBtn"), chipCount: document.querySelectorAll("#detailContent .tag-chip").length }; })()`);
    eq(r.chipCount, O.tagsOf.get(video.id).size, '详情页 chip 数量');
    eq(r.snap.view, 'videos', '应跳转到视频列表');
    eq(r.snap.folderId, 'all', '范围应为全部视频');
    eq(JSON.stringify(r.snap.selectedTags), JSON.stringify([tag.id]), '已选标签');
    eq(r.snap.resultCount, O.tagCount.get(tag.id), '结果数应等于该标签的使用次数');
    eq(r.snap.query, '', '关键词应被清空');
    eq(r.tagsBtn, '标签 1', '标签按钮计数');
  });
  await check('文本按字面安全渲染：尖括号标题、HTML 实体简介、换行保留', async () => {
    if (!O.angleTitle || !O.entityDesc) return false;
    await V('__v.goAll()');
    await V(`__v.openDetail(${JSON.stringify(O.angleTitle.bvid)}, ${JSON.stringify(O.angleTitle.title)})`);
    let d = await V('__v.detail()');
    eq(d.title.replace(/已失效$/, ''), O.angleTitle.title, '尖括号标题应原样显示');
    expect(d.titleChildTags.every((t) => t === '#text' || t === 'SPAN'), '标题不应生成来自数据的元素：' + d.titleChildTags.join(','));
    await V('__v.goAll()');
    await V(`__v.openDetail(${JSON.stringify(O.entityDesc.bvid)})`);
    d = await V('__v.detail()');
    eq(d.desc, O.entityDesc.description, '简介应原样显示（实体不解码）');
    eq(d.descChildElements, 0, '简介区不应有子元素');
    eq(d.descWhiteSpace, 'pre-wrap', '简介应保留换行');
    expect(d.desc.includes('\r') === O.entityDesc.description.includes('\r'), '换行符应保留');
    await V('__v.goAll()');
  });

  // ===== 三、复制与打开（桥接契约） =====
  const copyCases = [
    ['原生桥 copyText 返回 true → 提示已复制', true, true, 'toast'],
    ['原生桥 copyText 返回 false → 回退网页剪贴板或手动复制', true, false, 'fallback'],
    ['原生桥 copyText 抛错 → 回退网页剪贴板或手动复制', true, 'throw', 'fallback'],
    ['无原生桥 → 网页剪贴板或手动复制', false, true, 'fallback']
  ];
  const COPY_BV = O.videos[0].bvid;
  for (const [label, bridge, result, mode] of copyCases) {
    await check('复制 BV：' + label, async () => {
      await V('__v.goAll()');
      await V(`__v.setBridge(${bridge}); window.__copyResult = ${JSON.stringify(result)}; window.__calls.copy.length = 0; document.getElementById("toast").hidden = true;`);
      await V(`(async () => { await __v.openDetail(${JSON.stringify(COPY_BV)}); __v.click("#detailContent .detail-actions button", "复制 BV"); await new Promise((r) => setTimeout(r, 400)); })()`);
      const state = await V('({ toast: document.getElementById("toast").hidden ? "" : document.getElementById("toast").textContent, manual: document.getElementById("manualCopyDialog").open ? document.getElementById("manualCopyInput").value : null, copy: [...window.__calls.copy] })');
      if (bridge) expect(state.copy.length >= 1 && state.copy.length <= 2 && state.copy.every((t) => t === COPY_BV), '原生桥应收到该 BV 号（可重复调用）：' + JSON.stringify(state.copy));
      else eq(state.copy.length, 0, '无桥时不应调用原生复制');
      if (mode === 'toast') includes(state.toast, COPY_BV + ' 已复制', '提示');
      else expect(state.toast.includes(COPY_BV + ' 已复制') || state.manual === COPY_BV, '应提示已复制，或弹出手动复制框并填入 BV 号');
      if (state.manual) await V('document.getElementById("closeManualCopyBtn").click()');
    });
  }
  await check('打开 B 站：有桥时调用 openVideo(bvid, url)', async () => {
    await V('__v.goAll()'); await V('__v.setBridge(true)');
    await V(`(async () => { await __v.openDetail(${JSON.stringify(COPY_BV)}); window.__calls.openVideo.length = 0; __v.click("#detailContent .detail-actions button", "打开 B 站"); })()`);
    const v = O.videos[0];
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[v.bvid, v.bvidUrl]]), 'openVideo 参数');
    eq((await V('window.__calls.open')).length, 0, '有桥时不应调用 window.open');
    const safeLinks = [v.bvidUrl, v.uploaderSpaceUrl].filter((u) => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)bilibili\.com$/.test(x.hostname); } catch (_) { return false; } }).sort();
    eq(JSON.stringify((await V('__v.detail().links')).slice().sort()), JSON.stringify(safeLinks), '详情内可点击链接');
  });
  await check('打开 B 站：无桥时打开 bilibili 网页', async () => {
    await V('__v.goAll()'); await V('__v.setBridge(false)');
    await V(`(async () => { window.__calls.open.length = 0; await __v.openDetail(${JSON.stringify(COPY_BV)}); __v.click("#detailContent .detail-actions button", "打开 B 站"); })()`);
    const calls = await V('window.__calls.open');
    eq(calls.length, 1, 'window.open 调用次数');
    eq(calls[0][0], O.videos[0].bvidUrl, '打开地址');
  });
  await check('列表行“复制 BV”按钮走同一复制逻辑', async () => {
    await V('__v.goAll()'); await V('__v.setBridge(true)');
    await V(`__v.search(${JSON.stringify(COPY_BV)})`);
    await V('window.__copyResult = true; window.__calls.copy.length = 0; document.getElementById("toast").hidden = true;');
    await V('document.querySelector("#videoList .copy-row").click()');
    await sleep(400);
    const state = await V('({ toast: document.getElementById("toast").hidden ? "" : document.getElementById("toast").textContent, copy: [...window.__calls.copy] })');
    eq(JSON.stringify(state.copy), JSON.stringify([COPY_BV]), '原生桥收到的文本');
    includes(state.toast, COPY_BV + ' 已复制，可去 B 站 App 搜索', '提示');
  });
  // 与页面无关地独立计算“安全视频地址”：仅接受 https 的 bilibili.com 域，否则回落到拼接地址。
  const safeVideoUrl = (v) => { try { const x = new URL(v.bvidUrl); return x.protocol === 'https:' && /(^|\.)bilibili\.com$/.test(x.hostname) ? x.href : `https://www.bilibili.com/video/${v.bvid}/`; } catch (_) { return `https://www.bilibili.com/video/${v.bvid}/`; } };
  const clearOpenCalls = 'window.__calls.open.length = 0; window.__calls.openVideo.length = 0; window.__calls.chooseVideoApp.length = 0;';
  const clickRowButton = async (selector, clear = true) => {
    await V(`__v.search(${JSON.stringify(COPY_BV)})`);
    if (clear) await V(clearOpenCalls);
    return V(`(() => { const r = document.querySelector('#videoList .video-row'); const labels = [...r.querySelectorAll('.video-actions button')].map((b) => b.textContent); r.querySelector(${JSON.stringify(selector)}).click(); return { labels, inMain: !!r.querySelector('.video-main .video-actions'), view: window.BiliShelfApp.getSnapshot().view }; })()`);
  };
  await check('列表行“打开 B 站”：无需进入详情，有桥时调用 openVideo(bvid, url)', async () => {
    await V('__v.setBridge(true)');
    const row = await clickRowButton('.open-row');
    const v = O.videos[0];
    eq(JSON.stringify(row.labels), JSON.stringify(['复制 BV', '打开 B 站', '选择应用']), '操作行按钮');
    expect(!row.inMain && row.view === 'videos', '操作行应位于主按钮之外，点击后不应进入详情：' + JSON.stringify(row));
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), 'openVideo 参数');
    eq((await V('window.__calls.chooseVideoApp.length')) + (await V('window.__calls.open.length')), 0, '不应调用 chooseVideoApp 或 window.open');
  });
  await check('列表行“选择应用”：壳提供 chooseVideoApp 时调用 chooseVideoApp(bvid, url)', async () => {
    await V('__v.setBridge(true)');
    await clickRowButton('.choose-row');
    const v = O.videos[0];
    eq(JSON.stringify(await V('window.__calls.chooseVideoApp')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), 'chooseVideoApp 参数');
    eq((await V('window.__calls.openVideo.length')) + (await V('window.__calls.open.length')), 0, '有 chooseVideoApp 时不应回退');
  });
  await check('列表行“选择应用”：旧壳无 chooseVideoApp 或调用抛错时回退 openVideo', async () => {
    await V('__v.setBridge(true, false)');
    await clickRowButton('.choose-row');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[O.videos[0].bvid, safeVideoUrl(O.videos[0])]]), '无 chooseVideoApp 时应回退 openVideo');
    eq(await V('window.__calls.chooseVideoApp.length'), 0, '不应凭空调用 chooseVideoApp');
    await V('__v.setBridge(true, "throw")');
    await clickRowButton('.choose-row');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[O.videos[0].bvid, safeVideoUrl(O.videos[0])]]), 'chooseVideoApp 抛错时应回退 openVideo');
  });
  await check('列表行“打开 B 站 / 选择应用”：无桥（浏览器）时均打开 bilibili 网页', async () => {
    await V('__v.setBridge(false)');
    await clickRowButton('.choose-row');
    await clickRowButton('.open-row', false);
    const opened = await V('window.__calls.open');
    eq(opened.length, 2, 'window.open 调用次数');
    eq(opened.map((c) => c[0]).join('|'), [safeVideoUrl(O.videos[0]), safeVideoUrl(O.videos[0])].join('|'), '打开地址');
    eq(await V('window.__calls.openVideo.length + window.__calls.chooseVideoApp.length'), 0, '无桥时不应调用原生方法');
  });
  await check('详情页：复制 BV / 打开 B 站 / 选择应用 / 保存封面 四种操作齐备并走对应桥', async () => {
    await V('__v.setBridge(true)'); await V(clearOpenCalls);
    await V(`(async () => { await __v.openDetail(${JSON.stringify(COPY_BV)}); __v.click("#detailContent .detail-actions button", "选择应用"); __v.click("#detailContent .detail-actions button", "打开 B 站"); })()`);
    eq(JSON.stringify(await V('[...document.querySelectorAll("#detailContent .detail-actions button")].map((b) => b.textContent)')), JSON.stringify(['复制 BV', '打开 B 站', '选择应用', '保存封面']), '详情操作按钮');
    const v = O.videos[0];
    eq(JSON.stringify(await V('window.__calls.chooseVideoApp')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '详情“选择应用”');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '详情“打开 B 站”');
  });

  // ===== 三 b、v1.2.0 新桥：应用选择抽屉 / 保存封面 / 清除缓存（全部 mock，不访问外网） =====
  const safeCoverUrl = (v) => { try { const x = new URL(v.coverUrl); return x.protocol === 'https:' && /(^|\.)hdslb\.com$/.test(x.hostname) ? x.href : null; } catch (_) { return null; } };
  const clearNewCalls = 'window.__calls.listVideoApps.length = 0; window.__calls.openVideoApp.length = 0; window.__calls.clearDefaultVideoApp.length = 0; window.__calls.clearCache.length = 0; window.__calls.saveCover.length = 0;';
  const resetAppCfg = 'Object.assign(window.__appCfg, { defaultPackage: "", launchResult: true, listJson: null, listThrow: false, clearCacheResult: true, clearCacheThrow: false });';
  const mockApps = [
    { package: 'tv.danmaku.bili', label: '哔哩哔哩', icon: 'data:image/png;base64,AAAA' },
    { package: 'com.bilibili.app.blue', label: '哔哩哔哩概念版', icon: 'javascript:alert(1)' },
    { package: 'tv.danmaku.bilibilihd', label: '哔哩哔哩HD', icon: '' }
  ];
  await check('新桥打开 B 站：有默认应用时直接 openVideoApp(默认包, bvid, url)，不开抽屉', async () => {
    await V('__v.goAll()');
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} window.__appCfg.defaultPackage = "tv.danmaku.bili"; ${clearOpenCalls} ${clearNewCalls}`);
    const row = await clickRowButton('.open-row');
    const v = O.videos[0];
    eq(JSON.stringify(await V('window.__calls.listVideoApps')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), 'listVideoApps 参数');
    eq(JSON.stringify(await V('window.__calls.openVideoApp')), JSON.stringify([['tv.danmaku.bili', v.bvid, safeVideoUrl(v)]]), 'openVideoApp 参数');
    eq(await V('window.__calls.openVideo.length + window.__calls.open.length'), 0, '不应回退旧 openVideo 或 window.open');
    expect(!(await V('__v.appDrawer()')).open, '有默认直启时不应打开抽屉');
    expect(row.view === 'videos', '不应进入详情');
  });
  await check('新桥打开 B 站：无默认时打开应用抽屉，按 listVideoApps 渲染名称/图标/占位', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearOpenCalls} ${clearNewCalls}`);
    await clickRowButton('.open-row');
    const d = await V('__v.appDrawer()');
    expect(d.open && d.backdrop && d.overflow === 'hidden', '抽屉应打开并锁定滚动：' + JSON.stringify(d));
    eq(d.help, '选择打开应用，选择后设为默认', '抽屉说明文字');
    eq(JSON.stringify(d.rows.map((r) => r.name)), JSON.stringify(mockApps.map((a) => a.label)), '应用名（textContent）');
    eq(d.rows[0].iconSrc, mockApps[0].icon, '合法 data 图标应写入 img.src');
    expect(d.rows[1].iconSrc === null && d.rows[1].iconSvg && d.rows[2].iconSrc === null && d.rows[2].iconSvg, '非法/空图标不得写入 img.src，应使用内联 SVG 占位：' + JSON.stringify(d.rows));
    expect(d.rows.every((r) => r.badge === null) && d.clearHidden, '无默认时不应有徽标，“清除默认”应隐藏');
    eq(await V('window.__calls.openVideoApp.length + window.__calls.openVideo.length + window.__calls.open.length'), 0, '打开抽屉不应启动任何应用');
    await V('__v.closeAppDrawer()');
  });
  await check('应用抽屉：点击应用行调用 openVideoApp(pkg, bvid, url)，成功后关闭并还原滚动', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearOpenCalls} ${clearNewCalls}`);
    await clickRowButton('.choose-row');
    const v = O.videos[0];
    await V('document.querySelectorAll("#appList .app-option")[2].click()');
    eq(JSON.stringify(await V('window.__calls.openVideoApp')), JSON.stringify([[mockApps[2].package, v.bvid, safeVideoUrl(v)]]), 'openVideoApp 参数');
    const d = await V('__v.appDrawer()');
    expect(!d.open && !d.backdrop && d.overflow === '', '成功后应关闭抽屉并还原滚动：' + JSON.stringify(d));
  });
  await check('新桥选择应用：有默认也始终开抽屉；默认行带“当前默认”徽标，footer 显示“清除默认”', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} window.__appCfg.defaultPackage = "tv.danmaku.bili"; ${clearOpenCalls} ${clearNewCalls}`);
    await clickRowButton('.choose-row');
    const d = await V('__v.appDrawer()');
    expect(d.open, '应打开抽屉');
    eq(JSON.stringify(d.rows.map((r) => r.badge)), JSON.stringify(['当前默认', null, null]), '仅默认行带徽标');
    expect(!d.clearHidden, '有默认时应显示“清除默认”');
    eq(await V('window.__calls.openVideoApp.length'), 0, '选择应用不应直接启动');
    await V('__v.closeAppDrawer()');
  });
  await check('应用抽屉：openVideoApp 返回 false 时不关抽屉并刷新默认标记', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} window.__appCfg.defaultPackage = "tv.danmaku.bili"; ${clearOpenCalls} ${clearNewCalls}`);
    await clickRowButton('.choose-row');
    const v = O.videos[0];
    // 模拟原生启动失败后的行为：清除失效默认并 Toast，网页随后重新拉取列表。
    await V('window.__appCfg.launchResult = false; window.__appCfg.defaultPackage = ""; document.querySelectorAll("#appList .app-option")[0].click();');
    eq(JSON.stringify(await V('window.__calls.openVideoApp')), JSON.stringify([[mockApps[0].package, v.bvid, safeVideoUrl(v)]]), 'openVideoApp 参数');
    const d = await V('__v.appDrawer()');
    expect(d.open, '启动失败不应关闭抽屉');
    expect(d.rows.every((r) => r.badge === null) && d.clearHidden, '刷新后不应残留默认徽标：' + JSON.stringify(d.rows));
    await V(`__v.closeAppDrawer(); ${resetAppCfg}`);
  });
  await check('应用抽屉：清除默认调用 clearDefaultVideoApp 一次，徽标消失并 toast', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} window.__appCfg.defaultPackage = "tv.danmaku.bili"; ${clearOpenCalls} ${clearNewCalls} document.getElementById("toast").hidden = true;`);
    await clickRowButton('.choose-row');
    await V('document.getElementById("clearDefaultAppBtn").click()');
    eq(await V('window.__calls.clearDefaultVideoApp.length'), 1, 'clearDefaultVideoApp 调用次数');
    const d = await V('__v.appDrawer()');
    expect(d.open && d.rows.every((r) => r.badge === null) && d.clearHidden, '清除后抽屉保留、徽标与按钮消失：' + JSON.stringify(d));
    eq(await V('__v.toast()'), '已清除默认打开应用', '提示');
    await V('__v.closeAppDrawer()');
  });
  await check('应用抽屉：Escape / 遮罩 / popstate 均可关闭并还原滚动', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearOpenCalls} ${clearNewCalls}`);
    await clickRowButton('.choose-row');
    await V('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
    let d = await V('__v.appDrawer()');
    expect(!d.open && d.overflow === '', 'Escape 应关闭：' + JSON.stringify(d));
    await clickRowButton('.choose-row');
    await V('document.getElementById("appBackdrop").click()');
    d = await V('__v.appDrawer()');
    expect(!d.open && d.overflow === '', '遮罩点击应关闭：' + JSON.stringify(d));
    await clickRowButton('.choose-row');
    await V('(async () => { history.back(); await new Promise((r) => setTimeout(r, 150)); })()');
    d = await V('__v.appDrawer()');
    expect(!d.open && d.overflow === '', 'popstate 应关闭：' + JSON.stringify(d));
    await V('(async () => { history.forward(); await new Promise((r) => setTimeout(r, 150)); })()');
    await V('__v.goAll()'); await V('__v.reset()');
  });
  await check('新桥 listVideoApps 抛错/坏 JSON/空 apps：回退旧 openVideo/chooseVideoApp，不开抽屉', async () => {
    await V(`__v.setBridge(true, true, true); ${resetAppCfg}`);
    const v = O.videos[0];
    await V('window.__appCfg.listThrow = true;');
    await clickRowButton('.open-row');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '抛错时 openVideo 回退');
    expect(!(await V('__v.appDrawer()')).open, '抛错时不开抽屉');
    await V('window.__appCfg.listThrow = false; window.__appCfg.listJson = "not json";');
    await clickRowButton('.open-row');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '坏 JSON 时 openVideo 回退');
    await V('window.__appCfg.listJson = JSON.stringify({ apps: [], defaultPackage: "" });');
    await clickRowButton('.choose-row');
    eq(JSON.stringify(await V('window.__calls.chooseVideoApp')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '空 apps 时 chooseVideoApp 回退');
    expect(!(await V('__v.appDrawer()')).open, '空 apps 时不开抽屉');
    await V('window.__appCfg.listJson = null; window.__appCfg.listThrow = true;');
    await clickRowButton('.choose-row');
    eq(JSON.stringify(await V('window.__calls.chooseVideoApp')), JSON.stringify([[v.bvid, safeVideoUrl(v)]]), '抛错时 chooseVideoApp 回退');
    await V(resetAppCfg);
    eq(await V('window.__calls.openVideoApp.length'), 0, '回退路径不应调用 openVideoApp');
  });
  const coverVideo = O.videos.find((v) => safeCoverUrl(v));
  await check('保存封面：桥接 saveCover(url, bvid)、加载遮罩、防重复与两个全局回调', async () => {
    if (!coverVideo) return false;
    await V('__v.goAll()');
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearNewCalls}`);
    await V(`__v.openDetail(${JSON.stringify(coverVideo.bvid)}, ${JSON.stringify(coverVideo.title)})`);
    await V('__v.click("#detailContent .detail-actions button", "保存封面")');
    eq(JSON.stringify(await V('window.__calls.saveCover')), JSON.stringify([[safeCoverUrl(coverVideo), coverVideo.bvid]]), 'saveCover 参数');
    expect(await V('!document.getElementById("loadingOverlay").hidden && document.getElementById("loadingText").textContent === "正在保存封面…"'), '应显示保存中遮罩');
    await V('__v.click("#detailContent .detail-actions button", "保存封面")');
    eq(await V('window.__calls.saveCover.length'), 1, '保存中重复点击不应再次调用桥');
    await V(`window.bilishelfNativeCoverSaved(${JSON.stringify(coverVideo.bvid)}, "相册/BiliShelf")`);
    expect(await V('document.getElementById("loadingOverlay").hidden'), '成功回调应隐藏遮罩');
    eq(await V('__v.toast()'), '封面已保存到相册/BiliShelf', '成功提示');
    await V('__v.click("#detailContent .detail-actions button", "保存封面")');
    await V(`window.bilishelfNativeCoverError(${JSON.stringify(coverVideo.bvid)}, "存储空间不足")`);
    expect(await V('document.getElementById("loadingOverlay").hidden'), '失败回调应隐藏遮罩');
    eq(await V('__v.toast()'), '保存封面失败：存储空间不足', '失败提示');
    eq(await V('window.__calls.saveCover.length'), 2, '回调后应可再次保存');
    await V('__v.goAll()');
  });
  await check('保存封面（无桥）：fetch→blob→a[download="BV号.jpg"]；fetch 失败改新窗口打开（mock，不联网）', async () => {
    if (!coverVideo) return false;
    await V('__v.goAll()');
    await V('__v.setBridge(false)');
    await V(`__v.openDetail(${JSON.stringify(coverVideo.bvid)}, ${JSON.stringify(coverVideo.title)})`);
    const r = await V(`(async () => {
      const realFetch = window.fetch, realCreate = URL.createObjectURL, realRevoke = URL.revokeObjectURL, realClick = HTMLAnchorElement.prototype.click;
      const fetched = [], downloads = [];
      URL.createObjectURL = (blob) => { downloads.push(['create', blob instanceof Blob]); return 'blob:mock-cover'; };
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function () { if (this.download) downloads.push(['download', this.download, this.href]); else realClick.call(this); };
      window.fetch = async (u) => { fetched.push(String(u)); return { ok: true, blob: async () => new Blob(['x'], { type: 'image/jpeg' }) }; };
      __v.click('#detailContent .detail-actions button', '保存封面');
      await new Promise((res) => setTimeout(res, 120));
      const okPhase = { fetched: [...fetched], downloads: [...downloads], toast: __v.toast() };
      fetched.length = 0; downloads.length = 0; window.__calls.open.length = 0;
      window.fetch = async (u) => { fetched.push(String(u)); throw new Error('CORS'); };
      __v.click('#detailContent .detail-actions button', '保存封面');
      await new Promise((res) => setTimeout(res, 120));
      const failPhase = { fetched: [...fetched], opened: window.__calls.open.map((c) => c[0]), toast: __v.toast() };
      window.fetch = realFetch; URL.createObjectURL = realCreate; URL.revokeObjectURL = realRevoke; HTMLAnchorElement.prototype.click = realClick;
      return { okPhase, failPhase };
    })()`);
    eq(JSON.stringify(r.okPhase.fetched), JSON.stringify([safeCoverUrl(coverVideo)]), 'fetch 地址');
    expect(r.okPhase.downloads.some((d) => d[0] === 'create' && d[1]), '应创建 blob URL');
    expect(r.okPhase.downloads.some((d) => d[0] === 'download' && d[1] === coverVideo.bvid + '.jpg' && d[2] === 'blob:mock-cover'), '应触发 a[download="BV号.jpg"]：' + JSON.stringify(r.okPhase.downloads));
    eq(JSON.stringify(r.failPhase.fetched), JSON.stringify([safeCoverUrl(coverVideo)]), '失败分支仍先尝试 fetch');
    eq(JSON.stringify(r.failPhase.opened), JSON.stringify([safeCoverUrl(coverVideo)]), 'fetch 失败应新窗口打开封面');
    includes(r.failPhase.toast, '已在新窗口打开封面，可长按保存', '失败分支提示');
    await V('__v.goAll()');
  });
  await check('设置页：新增“缓存”卡片，数据管理文案更新；清除缓存调用一次与 toast、失败/无桥提示', async () => {
    await V('__v.settings()');
    const text = await V('document.getElementById("settingsView").innerText');
    includes(text, '封面联网加载时会进入 WebView 网络缓存', '缓存卡片说明');
    includes(text, '封面仅在联网时加载，网络缓存可在下方清除', '数据管理新文案');
    notIncludes(text, '不做离线缓存', '旧文案应移除');
    eq(await V('document.getElementById("clearCacheBtn").textContent'), '清除缓存', '按钮文案');
    expect(await V('document.getElementById("clearCacheBtn").classList.contains("secondary-btn")'), '按钮应为 secondary-btn');
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearNewCalls} document.getElementById("toast").hidden = true;`);
    await V('document.getElementById("clearCacheBtn").click()');
    eq(await V('window.__calls.clearCache.length'), 1, 'clearCache 调用次数');
    eq(await V('__v.toast()'), '缓存已清除，封面将重新联网加载', '成功提示');
    await V('window.__appCfg.clearCacheResult = false; document.getElementById("clearCacheBtn").click();');
    eq(await V('__v.toast()'), '清除缓存失败', '返回 false 提示');
    await V('window.__appCfg.clearCacheThrow = true; document.getElementById("clearCacheBtn").click();');
    eq(await V('__v.toast()'), '清除缓存失败', '抛错提示');
    await V('__v.setBridge(false); document.getElementById("clearCacheBtn").click();');
    eq(await V('__v.toast()'), '当前环境未缓存封面，无需清理', '无桥提示');
    await V(resetAppCfg);
  });
  await check('底部导航与空状态：内联 SVG 线性图标，无“夹/全/设”单字，有可访问名称与当前态颜色', async () => {
    await V('__v.goAll()');
    const nav = await V(`(() => {
      const btns = [...document.querySelectorAll('#bottomNav .nav-btn')];
      const probe = document.createElement('span'); probe.style.color = 'var(--primary)'; document.body.append(probe);
      const primary = getComputedStyle(probe).color; probe.remove();
      const active = document.querySelector('#bottomNav .nav-btn.active');
      return {
        count: btns.length,
        labels: btns.map((b) => b.getAttribute('aria-label')),
        texts: btns.map((b) => b.querySelector('span')?.textContent ?? ''),
        svgs: btns.map((b) => { const s = b.querySelector(':scope > svg'); return s ? { hidden: s.getAttribute('aria-hidden'), stroke: s.getAttribute('stroke'), shapes: s.querySelectorAll('path, circle').length, fill: s.getAttribute('fill') } : null; }),
        current: btns.map((b) => b.getAttribute('aria-current')),
        activeColor: active ? getComputedStyle(active).color : null,
        activeIconColor: active ? getComputedStyle(active.querySelector('svg')).color : null,
        primary,
        emptyIcons: [...document.querySelectorAll('#videoEmpty .empty-mark svg[aria-hidden="true"], #videoEmpty .empty-mark svg path')].length,
        emptyText: document.querySelector('#videoEmpty .empty-mark')?.textContent,
        externalIconLib: typeof window.lucide + typeof window.feather + document.querySelectorAll('link[href*="icon"], script[src*="icon"], svg use').length
      };
    })()`);
    eq(nav.count, 3, '导航入口数');
    eq(JSON.stringify(nav.texts), JSON.stringify(['收藏夹', '全部视频', '设置']), '导航文字');
    eq(JSON.stringify(nav.labels), JSON.stringify(nav.texts), '可访问名称应与可见文字一致');
    expect(nav.svgs.every((s) => s && s.hidden === 'true' && s.stroke === 'currentColor' && s.fill === 'none' && s.shapes >= 1), '每个入口应有 aria-hidden、描边为 currentColor 的线性 SVG：' + JSON.stringify(nav.svgs));
    expect(nav.texts.every((t) => !/^[夹全设]$/.test(t)), '不应再使用单字图标');
    eq(JSON.stringify(nav.current), JSON.stringify([null, 'page', null]), '当前项应为“全部视频”并带 aria-current="page"');
    expect(nav.activeColor === nav.primary && nav.activeIconColor === nav.primary, '当前项文字与图标应使用主题色：' + JSON.stringify({ active: nav.activeColor, icon: nav.activeIconColor, primary: nav.primary }));
    expect(nav.emptyIcons >= 1 && nav.emptyText === '', '视频空态图标应为内联 SVG：' + nav.emptyText);
    eq(String(nav.externalIconLib), 'undefinedundefined0', '不应加载任何外部图标库');
  });
  await check('设置页“隐私与打开方式”：说明默认打开方式可更换/清除，浏览器打开网页', async () => {
    await V('__v.settings()');
    const text = await V('document.getElementById("settingsView").innerText');
    for (const needle of ['隐私与打开方式', '原生壳', '默认打开方式', '选择应用', '更换或清除', '浏览器', 'bilibili.com', '不会上传']) includes(text, needle, '隐私文案');
  });
  await check('390px 手机宽度：列表行三枚操作按钮不重叠不截断、标题可读、底部导航不遮挡', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    try {
      await V('__v.setBridge(false)');
      await V('__v.goAll()');
      const m = await V(`(() => {
        const vw = document.documentElement.clientWidth;
        const rows = [...document.querySelectorAll('#videoList .video-row')].slice(0, 5);
        const rowInfo = rows.map((r) => {
          const rr = r.getBoundingClientRect();
          const nodes = [...r.querySelectorAll('.video-actions button')];
          const btns = nodes.map((b) => b.getBoundingClientRect());
          const main = r.querySelector('.video-main').getBoundingClientRect();
          return {
            count: btns.length,
            overflow: btns.some((b) => b.left < rr.left - 0.5 || b.right > rr.right + 0.5),
            overlap: btns.some((a, i) => btns.some((b, j) => i < j && a.left < b.right - 0.5 && b.left < a.right - 0.5)),
            textOverflow: nodes.some((b) => b.scrollWidth > b.clientWidth + 1),
            minW: Math.min(...btns.map((b) => b.width)), minH: Math.min(...btns.map((b) => b.height)),
            copyW: r.querySelector('.video-copy').getBoundingClientRect().width,
            titleW: r.querySelector('.video-title').getBoundingClientRect().width,
            titleClampedLines: Math.round(r.querySelector('.video-title').getBoundingClientRect().height / (parseFloat(getComputedStyle(r.querySelector('.video-title')).lineHeight))),
            below: btns.every((b) => b.top >= main.bottom - 0.5)
          };
        });
        const nav = document.getElementById('bottomNav').getBoundingClientRect();
        const navBtns = [...document.querySelectorAll('#bottomNav .nav-btn')].map((b) => b.getBoundingClientRect());
        return { vw, scrollW: document.documentElement.scrollWidth, rowInfo, nav: { top: nav.top, left: nav.left, right: nav.right, w: nav.width }, navMin: Math.min(...navBtns.map((b) => b.width)), navSvg: [...document.querySelectorAll('#bottomNav .nav-btn svg')].map((s) => s.getBoundingClientRect().width), paddingBottom: parseFloat(getComputedStyle(document.getElementById('main')).paddingBottom) };
      })()`);
      eq(m.vw, 390, '视口宽度');
      expect(m.scrollW <= 390, '页面不应出现横向滚动：' + m.scrollW);
      for (const [i, r] of m.rowInfo.entries()) {
        eq(r.count, 3, `第 ${i + 1} 行操作按钮数`);
        expect(!r.overflow && !r.overlap && !r.textOverflow, `第 ${i + 1} 行操作按钮溢出/重叠/文字截断：${JSON.stringify(r)}`);
        expect(r.minW >= 84 && r.minH >= 40, `第 ${i + 1} 行按钮触控尺寸过小：${JSON.stringify(r)}`);
        expect(r.copyW >= 180 && r.titleW >= 180 && r.titleClampedLines <= 2, `第 ${i + 1} 行标题区过窄：${JSON.stringify(r)}`);
        expect(r.below, `第 ${i + 1} 行操作行应位于封面/标题下方`);
      }
      expect(m.nav.left >= -0.5 && m.nav.right <= 390.5 && m.nav.w >= 380, '底部导航应铺满宽度且不超出视口：' + JSON.stringify(m.nav));
      expect(m.navMin >= 100, '底部导航每项宽度应 ≥ 100px：' + m.navMin);
      expect(m.navSvg.length === 3 && m.navSvg.every((w) => w >= 20 && w <= 26), '底部导航图标尺寸：' + JSON.stringify(m.navSvg));
      expect(m.paddingBottom >= 844 - m.nav.top, `main 底部留白应不小于导航高度：${m.paddingBottom} < ${844 - m.nav.top}`);
      await V(`__v.openDetail(${JSON.stringify(COPY_BV)})`);
      const d = await V(`(() => { const nodes = [...document.querySelectorAll('#detailContent .detail-actions button')]; const r = nodes.map((b) => b.getBoundingClientRect()); return { labels: nodes.map((b) => b.textContent), overlap: r.some((a, i) => r.some((b, j) => i < j && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)), widths: r.map((b) => b.width), tops: r.map((b) => b.top), bottoms: r.map((b) => b.bottom), textOverflow: nodes.some((b) => b.scrollWidth > b.clientWidth + 1) }; })()`);
      eq(JSON.stringify(d.labels), JSON.stringify(['复制 BV', '打开 B 站', '选择应用', '保存封面']), '详情操作按钮');
      expect(!d.overlap && !d.textOverflow && Math.min(...d.widths) >= 96, '390px 下详情按钮不应重叠或截断：' + JSON.stringify(d));
      expect(d.tops[0] === d.tops[1] && d.tops[2] === d.tops[3] && d.tops[2] >= d.bottoms[0] - 0.5, '390px 下详情四枚按钮应为 2×2 两行布局：' + JSON.stringify(d));
    } finally {
      await send('Emulation.clearDeviceMetricsOverride');
      await V('__v.goAll()');
    }
  });
  await check('宽屏（≥700px）：详情四枚操作按钮恢复单行四列，不重叠不截断', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
    try {
      await V('__v.setBridge(false)');
      await V(`__v.openDetail(${JSON.stringify(COPY_BV)})`);
      const d = await V(`(() => { const nodes = [...document.querySelectorAll('#detailContent .detail-actions button')]; const r = nodes.map((b) => b.getBoundingClientRect()); return { labels: nodes.map((b) => b.textContent), sameRow: r.every((b) => Math.abs(b.top - r[0].top) < 0.5), overlap: r.some((a, i) => r.some((b, j) => i < j && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)), textOverflow: nodes.some((b) => b.scrollWidth > b.clientWidth + 1) }; })()`);
      eq(JSON.stringify(d.labels), JSON.stringify(['复制 BV', '打开 B 站', '选择应用', '保存封面']), '详情操作按钮');
      expect(d.sameRow && !d.overlap && !d.textOverflow, '宽屏下四枚按钮应单行排列且不重叠不截断：' + JSON.stringify(d));
    } finally {
      await send('Emulation.clearDeviceMetricsOverride');
      await V('__v.goAll()');
    }
  });
  await check('查看器源码：图标全部为内联 SVG，不引用外部图标库或 CDN', async () => {
    const svgTags = html.match(/<svg\b/gi) || [];
    const hiddenSvgs = html.match(/<svg\b[^>]*\baria-hidden="true"/gi) || [];
    expect(svgTags.length >= 6, '内联 SVG 数量（3 个导航 + 1 个空态 + 2 个模板）：' + svgTags.length);
    eq(hiddenSvgs.length, svgTags.length, '每个内联 SVG 都应带 aria-hidden');
    eq((html.match(/<(script|link|img|iframe|use|image|object|embed|video|audio|source)\b[^>]*\b(src|href)\s*=\s*["']?\s*(https?:)?\/\//gi) || []).length, 0, '指向外部地址的 src/href');
    eq((html.match(/@import|url\(\s*['"]?(https?:)?\/\//gi) || []).length, 0, '@import 或远程 url()');
    eq((html.match(/<(link)\b/gi) || []).length, 0, 'link 标签数（不得引入图标字体/样式）');
    for (const lib of ['cdn.', 'unpkg.com', 'jsdelivr.net', 'fonts.googleapis', 'lucide', 'fontawesome', 'material-icons', 'iconfont']) notIncludes(html.toLowerCase(), lib, '第三方图标/字体依赖');
    expect(!/<span>\s*[夹全设]\s*<\/span>/.test(html), '不应残留“夹/全/设”单字图标');
  });

  // ===== 四、整库替换与备份 =====
  await check('再次导入：确认后整库替换，旧库成为唯一备份', async () => {
    await V('window.__confirmAnswer = true; window.__calls.confirm = 0;');
    await V('__v.importUrl("/lib/b.json", "b.json")');
    const view = await V('__v.foldersView()');
    includes(view.hero, 'verify-lib-b', '当前库应为库 B');
    const keys = await V('__v.idbKeys()');
    eq(JSON.stringify(keys.slice().sort()), JSON.stringify(['backup', 'current']), 'IndexedDB 键');
    const text = await V('__v.settings()');
    includes(text, '文件：b.json', '当前库文件名');
    includes(text, jsonName, '备份文件名'); includes(text, `${f(stat.videos)} 个视频`, '备份统计');
    eq(await V('__v.restoreButtonDisabled()'), false, '恢复按钮应可用');
    expect((await V('window.__calls.confirm')) >= 1, '整库替换前应弹出确认');
  });
  const badLibs = [
    ['版本不符（v2）', '/lib/bad-version.json', '不支持的数据版本'],
    ['顶层数组', '/lib/bad-array.json', '顶层必须是 JSON 对象'],
    ['关联指向不存在的视频', '/lib/bad-dangling.json', '引用了不存在的视频'],
    ['JSON 语法错误', '/lib/bad-syntax.json', '导入失败']
  ];
  for (const [label, url, needle] of badLibs) {
    await check('导入失败不破坏现有库：' + label, async () => {
      await V('document.getElementById("toast").hidden = true;');
      await V(`__v.importUrl(${JSON.stringify(url)}, "bad.json")`);
      const toast = await V('__v.toast()');
      includes(toast, '导入失败，当前库未改变', '失败提示'); includes(toast, needle, '失败原因');
      notIncludes(toast, '导入成功', '不应提示成功');
      const view = await V('__v.foldersView()');
      includes(view.hero, 'verify-lib-b', '当前库仍应为库 B');
      includes(await V('__v.settings()'), jsonName, '备份仍应是真实样例');
      eq(JSON.stringify((await V('__v.idbKeys()')).slice().sort()), JSON.stringify(['backup', 'current']), 'IndexedDB 键不变');
    });
  }
  await check('取消确认：不替换、不备份', async () => {
    await V('window.__confirmAnswer = false; document.getElementById("toast").hidden = true;');
    await V('__v.importUrl("/lib/xss.json", "xss.json")');
    notIncludes(await V('__v.toast()'), '导入成功', '不应提示成功');
    includes((await V('__v.foldersView()')).hero, 'verify-lib-b', '当前库仍应为库 B');
  });
  await check('恢复备份：当前库与备份交换，可再次恢复撤销', async () => {
    await V('window.__confirmAnswer = true;');
    await V('__v.settings()');
    await V('__v.click("#settingsContent button", "恢复此备份")');
    await V('__v.settle()');
    includes(await V('__v.toast()'), '备份已恢复', '提示');
    let text = await V('__v.settings()');
    includes(text, '文件：' + jsonName, '当前库应为真实样例'); includes(text, '恢复时间', '恢复时间');
    includes(text, 'b.json', '备份应为库 B');
    let view = await V('__v.foldersView()');
    includes(view.hero, real.meta.source, '首页来源');
    eq(view.head, `${f(stat.folders)} 个 · ${f(stat.folderItems)} 条入夹记录`, '首页统计');
    await V('__v.settings()'); await V('__v.click("#settingsContent button", "恢复此备份")'); await V('__v.settle()');
    text = await V('__v.settings()');
    includes(text, '文件：b.json', '再次恢复后当前库应为库 B'); includes(text, jsonName, '备份换回真实样例');
    await V('__v.settings()'); await V('__v.click("#settingsContent button", "恢复此备份")'); await V('__v.settle()');
    includes((await V('__v.settings()')), '文件：' + jsonName, '回到真实样例');
  });
  await check('刷新后当前库与备份都保留', async () => {
    await send('Page.reload');
    await run('for (let i = 0; i < 200 && !(window.BiliShelfApp && document.getElementById("loadingOverlay").hidden && window.BiliShelfApp.getSnapshot().hasData); i++) await new Promise((r) => setTimeout(r, 100)); return true;');
    await run('return (' + pageInit.toString() + ')();');
    const s = await V('__v.snap()');
    expect(s.hasData && s.hasBackup, '刷新后应有当前库和备份');
    includes((await V('__v.foldersView()')).hero, real.meta.source, '当前库');
    includes(await V('__v.settings()'), 'b.json', '备份');
    const backup = await V('__v.storedDigest("backup")');
    eq(backup.fileName, 'b.json', '备份文件名');
    eq(backup.hash, sha256(canonicalJson(libB)), '备份 backup.data 的 SHA-256 应与库 B 一致');
  });

  // ===== 五、XSS 与危险地址 =====
  await check('含注入载荷的库：全程不执行脚本、不生成元素、地址被拦截', async () => {
    await V('window.__confirmAnswer = true;');
    await V('__v.importUrl("/lib/xss.json", "xss.json")');
    await V('__v.goAll()');
    eq(String(await V('String(window.__xss)')), 'undefined', '导入后脚本不应被执行');
    const lists = await V('__v.loadAll()');
    expect(lists.some((r) => r.title === XSS_TITLE), '列表应显示载荷标题原文');
    await V(`__v.search(${JSON.stringify('<img')})`);
    expect((await V('__v.snap()')).resultCount >= 1, '应能按原文搜索到载荷');
    const row = await V('(() => ({ xss: String(window.__xss), bad: document.querySelector("#videoList img[src=\\"x\\"], #videoList svg, #videoList b, #videoList [onerror]")?.tagName || null, literal: document.querySelector("#videoList").innerText.includes(' + JSON.stringify(XSS_TITLE) + ') }))()');
    expect(row.bad === null, '列表区不应生成来自数据的元素');
    await V('__v.reset()');
    await V(`__v.openDetail(${JSON.stringify(xVideo.bvid)})`);
    const d = await V('__v.detail()');
    eq(d.title, XSS_TITLE, '详情标题原文');
    eq(d.desc, XSS_DESC, '简介原文（含实体与标签文本）');
    eq(d.descChildElements, 0, '简介区无子元素');
    expect(d.links.every((h) => h.startsWith('https://') && /(^|\.)bilibili\.com$/.test(new URL(h).hostname)), '详情链接只能是 bilibili 的 https 地址：' + JSON.stringify(d.links));
    eq(d.fields.bvidUrl, 'javascript:alert(1)', '危险 bvidUrl 以纯文本显示');
    eq(d.fields.uploaderSpaceUrl, 'javascript:alert(1)', '危险 uploaderSpaceUrl 以纯文本显示');
    expect(d.chips.includes(XSS_TAG), '标签名按原文显示为 chip');
    eq(d.coverDataSrc, 'javascript:alert(1)', '封面地址数据');
    expect(d.coverSrc === null || d.coverSrc === '', '危险封面地址不得写入 img.src');
    expect(d.placeholder !== null, '封面应显示占位');
    const dom = await V('(() => ({ xss: String(window.__xss), bad: document.querySelector("#detailContent img[src=\\"x\\"], #detailContent svg, #detailContent b, #detailContent [onerror]")?.tagName || null, links: [...document.querySelectorAll("#detailContent a[href]")].map((a) => a.getAttribute("href")) }))()');
    expect(dom.bad === null, '详情区不应生成来自数据的元素：' + dom.bad);
    await V('__v.setBridge(false); window.__calls.open.length = 0;');
    await V('__v.click("#detailContent .detail-actions button", "打开 B 站")');
    const opened = await V('window.__calls.open');
    eq(opened.length, 1, 'window.open 调用次数');
    eq(opened[0][0], `https://www.bilibili.com/video/${xVideo.bvid}/`, '危险地址应回落到拼接的 B 站地址');
    await V('__v.setBridge(true); window.__calls.openVideo.length = 0;');
    await V('__v.click("#detailContent .detail-actions button", "打开 B 站")');
    eq(JSON.stringify(await V('window.__calls.openVideo')), JSON.stringify([[xVideo.bvid, `https://www.bilibili.com/video/${xVideo.bvid}/`]]), '有桥时也应使用回落地址');
    // 危险封面地址（javascript:）不得触发保存：真实库全为合法 hdslb 地址，非法分支在此覆盖。
    await V(`__v.setBridge(true, true, true); ${resetAppCfg} ${clearNewCalls} document.getElementById("toast").hidden = true;`);
    await V('__v.click("#detailContent .detail-actions button", "保存封面")');
    eq(await V('window.__calls.saveCover.length'), 0, '危险封面地址不应调用 saveCover');
    eq(await V('__v.toast()'), '封面地址不可用', '危险封面地址提示');
    expect(await V('document.getElementById("loadingOverlay").hidden'), '拒绝保存时不应显示加载遮罩');
    await V('__v.reset()');
    const folders = await V('__v.foldersView()');
    expect(folders.cards.some((c) => c.name === XSS_FOLDER), '收藏夹名应按原文显示');
    await V(`__v.folder(${JSON.stringify(XSS_FOLDER)})`);
    expect((await V('__v.snap()')).resultCount === real.folderItems.filter((it) => it.folderId === xssFolderId).length, '改名后的收藏夹仍可进入');
    eq(String(await V('String(window.__xss)')), 'undefined', '浏览过程脚本不应被执行');
    expect((await V('__v.snap()')).hasBackup, '替换前应保留上一份库');
  });
  await check('查看器源码：不使用 innerHTML/eval，不引用外部脚本或样式', async () => {
    const script = html.slice(html.indexOf('<script>'));
    for (const [label, re] of [['innerHTML', /innerHTML/g], ['insertAdjacentHTML', /insertAdjacentHTML/g], ['outerHTML 赋值', /outerHTML\s*=[^=]/g], ['eval/new Function', /(^|[^\w.])(eval|Function)\s*\(/g], ['document.write', /document\s*\.\s*write/g]])
      eq((script.match(re) || []).length, 0, label);
    eq((html.match(/<(script|link)\b[^>]*\b(src|href)\s*=/gi) || []).length, 0, '外部 script/link 引用');
    eq((html.match(/<script\b/gi) || []).length, 1, 'script 标签数');
  });

  // ===== 六、清空 =====
  await check('清空当前库与备份：数据消失，主题设置保留', async () => {
    await V('__v.settings()');
    await V('__v.click("#themeOptions button", "深色")');
    await V('window.__confirmAnswer = true; document.getElementById("toast").hidden = true;');
    await V('__v.click("#clearDataBtn")');
    await V('__v.settle()');
    includes(await V('__v.toast()'), '已清空', '提示');
    const s = await V('__v.snap()');
    expect(!s.hasData && !s.hasBackup, '不应再有数据或备份');
    eq(JSON.stringify(await V('__v.idbKeys()')), JSON.stringify([]), 'IndexedDB 键');
    expect((await V('__v.foldersView()')).empty, '应回到未导入引导页');
    eq(await V('localStorage.getItem("bilishelf-theme")'), 'dark', '主题设置');
    eq(await V('document.documentElement.dataset.theme'), 'dark', '主题应用');
    await V('__v.settings()');
    eq(await V('__v.restoreButtonDisabled()'), true, '恢复按钮应禁用');
  });
}

main().then(() => {
  console.log(`\n通过 ${passed} · 失败 ${failed} · 跳过 ${skipped} · 页面未捕获异常 ${pageErrors.length}`);
  for (const e of pageErrors.slice(0, 5)) console.log('页面异常：' + String(e).split('\n')[0]);
  if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
  return finish(failed || pageErrors.length ? 1 : 0);
}).catch((error) => {
  console.error('验收脚本无法完成：', error?.stack || error);
  return finish(2);
});
