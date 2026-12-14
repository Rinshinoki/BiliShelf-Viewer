# 架构与数据契约

## 1. 组成

| 文件 | 职责 |
|---|---|
| `app/bilishelf-viewer.html` | 唯一网页源码：HTML/CSS/JS 单文件，无外部脚本或样式依赖；渲染、索引、筛选、IndexedDB、导入导出、同步 UI、标签 UI |
| `android/app/src/main/assets/bilishelf-viewer.html` | 网页副本，构建时必须与上者 SHA-256 一致 |
| `MainActivity.java` | WebView、SAF 文件选择、剪贴板、默认应用、网络缓存、保存封面、导出、原生桥 `BiliShelfNative` |
| `BiliSync.java` | 扫码登录、收藏夹同步、断点/范围/退避状态机 |
| `BiliTagEnrich.java` | 官方标签批量抓取原生线程（批大小/间隔、暂停继续停止） |

APK 通过 `file:///android_asset/bilishelf-viewer.html` 加载网页；网页以能力检测调用 `window.BiliShelfNative`，无桥或旧壳时回退网页/旧桥。

## 2. v1 数据格式

仅接受 `meta.version === "v1"`；顶层含：`meta`、`folders`、`articleFolders`、`videos`、`folderItems`、`tags`、`videoTags`、`followedUps`、`comments`、`articles`。空数组可缺失/为空。

- `meta`: `{version, exportedAt, exportedAtText, source}`；导出 source 约定 `bilishelf-extension-local`。
- `folders`: `{id, name, description, remoteMediaId, sortOrder, deletedAt, createdAt, updatedAt, groupName}`；`remoteMediaId` 对应 B 站 media_id，可为 null。
- `videos`: `{id, bvid, title, coverUrl, uploader, uploaderSpaceUrl, description, publishAt, bvidUrl, isInvalid, deletedAt, createdAt, updatedAt, folderCount, publishAtText, favoriteAt, favoriteAtText}`。`bvid` 唯一；同名标题不能去重。
- `folderItems`: `{id, folderId, videoId, addedAt, addedAtText}`；`(folderId,videoId)` 不可重复；表示多对多归属。
- `tags`: `{id, name, type:"system"|"custom", createdAt, archivedAt}`；名称唯一；system 为 B 站官方，custom 为本地标签。
- `videoTags`: `{id, videoId, tagId}`；`(videoId,tagId)` 不可重复，引用必须存在。
- 时间：毫秒 Unix；`*Text` 为 UTC+8 `YYYY-MM-DD HH:mm:ss`；`favoriteAt` 可为 null；收藏归属时间用 `folderItems.addedAt`。
- `folderCount` 若存在应等于实际 `folderItems` 数；整数 id 必须为正且各表内唯一；未知额外字段不用于关联。

关键不变量：所有实体引用必须有效；孤儿视频必须保留并在“全部视频”出现；一个视频可属多个夹；标签多选为 AND；原始文本按纯文本安全显示（禁止直接拼 `innerHTML`）；封面 URL 仅允许 HTTPS 的 `hdslb.com`，跳转限制 B 站 HTTPS/深链。

## 3. 存储与导入

- IndexedDB：库 `BiliShelfViewer`，store `kv`，键 `current` 与 `backup`。
- `current` 记录：`{data, stats, fileName, importedAt, restoredAt}`；`backup` 同形（无则 null）。
- 导入：解析 → `validateData(data)` → 单事务写入 current/backup（旧 current 变为最近 backup）→ 重建索引 → 刷新页面。失败不破坏原库。
- 恢复备份：单事务交换 current/backup，可再次恢复撤销。清空：删 current/backup，保留主题设置。
- 同步/富化增量写：全局串行队列（`dbWriteQueue`/`dbQueue`），整库替换（导入/恢复/清空）用代数守卫作废旧页/旧批；同步会话开始只轮换一次备份。
- 索引：`videosById`、`foldersById`、`tagsById`、`rowsByFolder`（按 addedAt 降序）、`membershipsByVideo`、`tagIdsByVideo` 等；列表分页渲染 50 条，懒加载可见封面。

## 4. 同步（只读）

登录：设置页“扫码登录 B 站” → 原生用 B 站 web QR 接口生成二维码 → 手机 B 站 App 确认 → 保存 SESSDATA/bili_jct/DedeUserID 到 Activity 私有 SharedPreferences。停止轮询用 `biliQrLoginCancel`，退出登录 `biliLogout`。

远端列表/同步使用：
- `x/web-interface/nav` 验证 `isLogin/mid`；
- `x/v3/fav/folder/created/list-all?up_mid=<mid>` 取收藏夹（`id/title/media_count`）；
- `x/v3/fav/resource/list?media_id=<fid>&pn=<page>&ps=20&keyword=&order=mtime&type=0&tid=0&platform=web` 逐页；无 `bvid` 时用 aid 查 `x/web-interface/view`；
- 官方标签 `x/tag/archive/tags?bvid=<bvid>`（独立富化任务，同步不逐视频抓）。

映射：bvid/bv_id；title；cover；upper.name→uploader、upper.mid→spaceUrl；pubtime*1000→publishAt；fav_time*1000→favoriteAt；attr>0/标题含“已失效视频”→isInvalid；收藏归属用 page 中 media 的 fav_time/addedAt。

### 状态机与范围

- 模式：单后台线程；`syncPause/syncResume/syncStop/syncCancel/syncStatus`；四个桥及 `syncPageAck/syncPageFail`。
- 分页回调 `bilishelfSyncPage(jsonStr)`：每页视频/成员；`folderComplete=true` 时附全量 `seenBvids`，网页按它裁剪该夹成员并重算 `folderCount`；网页落库成功后才 ack，原生才推进 `page`/夹索引。
- 断点在 SharedPreferences `bili_sync_checkpoint`（sessionId、folderOrder/folderTitles/scopeMediaIds、folderIndex、page、videosProcessed、seenBvids、completedFolderIds、riskCount、retryAttempt、phase、nextRunAt、manualPaused、summary、savedAt）。进程死亡最多重拉一页，幂等。
- 范围：`biliListFolders()` 异步 → `window.bilishelfFoldersList(jsonStr)` 回 `{ok:true,folders:[{remoteMediaId,title,mediaCount}]}` 或 `{ok:false,error}`。网页 `syncFavoritesScoped(scopeJson)`（scopeJson `{"mediaIds":[...]}`）为首选；旧无参 `syncFavorites()` 仍全量；Java 另有 `syncFavorites(String)` 重载。列表未加载就用无参全量；旧壳无列夹能力时提示退全量。
- 范围随断点保存并在 `syncStatus.scopeMediaIds` 返回；`syncResume` 不接受范围，恢复原范围。
- 恢复明确续跑时（`runSync(resume,...)`）restore 后必须 `syncManualPause=false`、`syncPhase="running"`、`syncNextRunAt=0`；否则 paused/manualPaused 会让 `syncGate` 等第二次继续。
- 节流（留余量）：页间隔约 1.2–1.8s，夹间约 2–3s，meta 约 0.45–0.7s，每 200 视频冷却约 12–16s，每页 20，超时 18s。
- 失败：412/风控 → paused、保留断点、仅手动继续（不自动续）；瞬态（网络/超时/408/429/5xx）→ waiting 指数退避（2s 起、上限 300s、抖动 0.75–1.25）；永久错误跳过该夹。每成功页衰减 risk/retry。
- 同步与标签抓取可并行；导入/恢复/清空先停二者。风控切换时 `syncRiskDialog` 只对 running+非手动 paused 弹一次；手动暂停不弹。

## 5. 官方标签富化

- 候选：`deletedAt==null`、有 bvid、没有任何 system 标签的活跃视频，id 升序。网页计算候选，原生 `tagsEnrichStart(candidatesJson,batchSize,intervalSeconds)` 只负责网络跑批。
- 范围：`computeTagEnrichCandidates(data, selectedFolderIds)`；省略/null=全部候选（**含未入夹孤儿视频，保持旧语义**）；`[]`=空；显式文件夹 id 集合按 `folderItems` 取并集去重。UI 显示每夹待补数；0 选禁用；运行/等待/暂停时锁定。
- 批：default 5，可 1–10；间隔 default 20s，可 20–300，另有 0–10s 抖动；批内逐视频节流约 1.6–2.5s。
- 结果：`bilishelfTagsBatch(jsonStr)` 内 `results/emptyIds/skippedIds/errors/progress`；`bilishelfTagsProgress(jsonStr)` 仅进度。绑定按规范化名称复用同名标签（含 custom），否则建 system；只读本地，不回写 B 站。
- 失败：风控 412→paused 并退避（15min×2^n，上限 2h，手动续）；瞬态→waiting 指数退避；永久→跳过该视频。空标签/永久失败为会话级 terminal，重启后未绑标签视频会重新候选。

## 6. 原生桥概览（`window.BiliShelfNative`）

- 基础：`copyText(bvid)`；`openVideo/chooseVideoApp/listVideoApps/openVideoApp/clearDefaultVideoApp`；`clearCache`；`saveCover(url,bvid)` + `bilishelfNativeCoverSaved/Error`。旧壳方法缺失时按能力回退。
- 登录/同步：`biliLoginStatus`、`biliQrLoginStart`、`biliQrLoginCancel`、`biliLogout`、`biliListFolders`、`syncFavorites()`、`syncFavoritesScoped(scopeJson)`、`syncPause/Resume/Stop/Cancel`、`syncStatus`、`syncPageAck/Fail`。回调：`bilishelfQrReady`、`bilishelfQrStatus`、`bilishelfFoldersList`、`bilishelfSyncProgress`、`bilishelfSyncPage`、`bilishelfSyncDone`（均 JSON 字符串）。
- 标签：`tagsEnrichStart/Pause/Resume/Stop/Status` → `bilishelfTagsBatch`/`bilishelfTagsProgress`。
- 导出：`exportJson(filename,content)`（API29+ MediaStore.Downloads，旧版 DIRECTORY_DOWNLOADS；无桥回落浏览器下载）。

## 7. 安全与边界

- 全部数据本地；无遥测、无自有服务器。登录凭据只存私有 SharedPreferences；`android:usesCleartextTraffic="false"`、`allowBackup="false"`。
- 原始文本全部纯文本渲染；`innerHTML/eval` 在产品代码中禁用；链接/封面正则校验；二维码只接收 PNG data URL。
- 封面由在线 CDN 加载，失败显示占位；不做应用级缓存（只有 WebView 网络缓存可清）。
- 分享/测试用的私人 JSON 不得提交；`data/`、`backup/`、`reference/` 等已 gitignore。
- 未实现：自动续跑、Retry-After、Android 后台保活/前台服务；后者资料在 Git 历史旧文档，可另开 issue 记录。

历史工作流程、详细 API 调研和逐版验收已压缩删除；当前只需维护本文所述的行为与契约。
