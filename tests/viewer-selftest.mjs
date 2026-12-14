// 阶段3 自测驱动（零依赖）：用本机 Chrome 无头模式打开真实的单文件查看器，
// 通过 CDP 执行 tests/selftest-page-*.js 中的断言，并输出 JSON 结果。
// 用法：node tests/viewer-selftest.mjs [app/bilishelf-viewer.html] [导出.json]
//   可用环境变量 CHROME 指定浏览器路径。使用独立临时用户目录，不触碰用户浏览器配置。
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [viewerArg, jsonArg] = process.argv.slice(2);
const viewerPath = resolve(viewerArg || join(here, '..', 'app', 'bilishelf-viewer.html'));
const jsonPath = resolve(jsonArg || join(here, '..', 'data', 'bilishelf-export-2026-12-13T11-57-24-681Z.json'));
const viewerUrl = pathToFileURL(viewerPath).href;
const jsonUrl = pathToFileURL(jsonPath).href;

const port = 9300 + Math.floor(Math.random() * 600);
const profile = mkdtempSync(join(tmpdir(), 'bilishelf-selftest-'));
const chromePath = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--allow-file-access-from-files', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = false;
try {
  let targets = [];
  for (let i = 0; i < 80 && !targets.length; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { /* 等待浏览器启动 */ }
    if (!targets.length) await sleep(250);
  }
  if (!targets.length) throw new Error('Chrome 调试端口未就绪');
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (body) => {
    const res = await send('Runtime.evaluate', { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error('页面脚本异常：' + (res.result.exceptionDetails.exception?.description || res.result.exceptionDetails.text));
    return res.result.result.value;
  };
  const navigate = async () => {
    await send('Page.navigate', { url: viewerUrl });
    await sleep(1200);
    await send('Runtime.evaluate', { expression: 'new Promise((r) => { const t = setInterval(() => { if (document.getElementById("loadingOverlay").hidden && window.BiliShelfApp) { clearInterval(t); r(1); } }, 50); })', awaitPromise: true });
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await navigate();
  const main = await evaluate(readFileSync(join(here, 'selftest-page-main.js'), 'utf8') + `\nreturn await runSelfTest(${JSON.stringify(jsonUrl)});`);
  await navigate(); // 重新加载：验证 IndexedDB 持久化与主题持久化
  const afterReload = await evaluate(readFileSync(join(here, 'selftest-page-reload.js'), 'utf8') + '\nreturn await runAfterReload();');
  await navigate(); // 重新加载：v1.3.0 同步/合并自测（干净页面）
  const sync = await evaluate(readFileSync(join(here, 'selftest-page-sync.js'), 'utf8') + '\nreturn await runSyncTest();');
  await navigate(); // 重新加载：v1.3.0 自定义标签/导出自测（干净页面）
  const tagsExport = await evaluate(readFileSync(join(here, 'selftest-page-tags-export.js'), 'utf8') + '\nreturn await runTagsExportTest();');
  await navigate(); // 重新加载：v1.3.0 Task C 官方标签富化自测（干净页面）
  const tagsEnrich = await evaluate(readFileSync(join(here, 'selftest-page-tags-enrich.js'), 'utf8') + '\nreturn await runTagsEnrichTest();');
  await navigate(); // 重新加载：v1.5.0 选夹范围与风控温和提醒自测（干净页面）
  const v15 = await evaluate(readFileSync(join(here, 'selftest-page-v15.js'), 'utf8') + '\nreturn await runV15Test();');
  await navigate(); // 重新加载：v1.5.1 关于/作者/仓库地址自测（干净页面）
  const about = await evaluate(readFileSync(join(here, 'selftest-page-about.js'), 'utf8') + '\nreturn await runAboutTest();');

  const checks = [...main.checks, ...afterReload.checks, ...sync.checks, ...tagsExport.checks, ...tagsEnrich.checks, ...v15.checks, ...about.checks];
  const report = {
    ranAt: new Date().toISOString(),
    viewer: viewerPath, exportJson: jsonPath, browser: 'Chrome headless (CDP)',
    passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length,
    pageErrors, checks, info: { ...main.info, ...afterReload.info, ...sync.info, ...tagsExport.info, ...tagsEnrich.info, ...v15.info, ...about.info }
  };
  const outPath = join(here, 'viewer-selftest.last-run.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  -> ' + JSON.stringify(c.detail)}`);
  console.log(`\n通过 ${report.passed} / 失败 ${report.failed}；页面未捕获异常 ${pageErrors.length} 个；信息：${JSON.stringify(report.info)}`);
  console.log('结果文件：' + outPath);
  failed = report.failed > 0 || pageErrors.length > 0;
} catch (error) {
  console.error('自测驱动执行失败：', error?.stack || error);
  failed = true;
} finally {
  try { chrome.kill(); } catch { /* 忽略 */ }
}
process.exit(failed ? 1 : 0);
