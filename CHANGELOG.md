# 更新日志

当前公开仓库仅提供 v1.5.2；本地另保留 v1.5.1 与 v1.4.0 回退包（`backup/apk-archive/`，不随公开仓库分发）。

## [1.5.2] - 2026-12-24

### 安全加固（安全审查整改，无新功能）
- 改用独立 release keystore 签名（`android/keystore/`，gitignore 本地孤本）；APK 不再 debuggable。**旧 Debug 包无法覆盖安装本版：先导出 JSON → 卸载 → 安装 → 导入。**
- API 请求（`BiliSync.httpGet`，标签抓取复用）改手动重定向：每跳强制 https + bilibili.com 白名单，防 Cookie 随跨域重定向外发。
- 封面下载重定向每跳复检 hdslb.com 白名单。
- WebView 关闭 `file://`/`content://` 访问；非 http(s) 跳转一律拦截。
- 网页同步合并改展开语义并剔除 `__proto__` 键（3 处，防单对象原型替换）；同步页 `folderRemoteId` 增加安全正整数校验。

### 许可合规（MIT 审计整改，审计结论双方均合规）
- HTML 与 BiliSync/BiliTagEnrich 补随文件版权头（上游 MIT © 2026 TLRK + Rinshinoki）。
- THIRD_PARTY_NOTICES 固化 ZXing core 3.5.3 无 NOTICE 文件的核验结论；PRIVACY 补 AS IS 免责行。

### 验证
- `viewer-selftest` 276/0/0；`verify` 62/0/0；Gradle clean assembleRelease 成功（JDK 17）。
- APK `release/BiliShelf-Viewer-v1.5.2.apk`：319,122 字节，SHA-256 `c87be0fc99db3bd78944ca9f18849c9fa0d0aec80cea003858811d78db0ce1df`，versionCode 9，v2 签名，证书 `CN=Rinshinoki, O=BiliShelf Viewer`；内嵌 HTML 与源码同哈希 `77c371c7e223f96597ef7c7aa7ad2f1e30d59e93c6e04cf0e5f7b7f5febe8c6d`。
- v1.5.x 交互仍待真机确认，见 `docs/USER_GUIDE.md`。

## [1.5.1] - 2026-12-14

### 新增
- 设置页“关于”卡片：作者 Rinshinoki、版本号、项目仓库地址和上游 BiliShelf 地址。
- 项目仓库地址可长按选中的文本，并提供“复制项目仓库地址”按钮（原生剪贴板失败时回退网页复制）。

### 文档与合规
- 根 MIT LICENSE（保留上游 TLRK 版权）、THIRD_PARTY_NOTICES.md、LICENSES/、PRIVACY.md、SECURITY.md、CONTRIBUTING.md。
- README 增加：非官方声明、基于原项目并支持原作者、功能冻结（不再加新功能，仅做问题修复）、不接受赞助、侵权下架渠道、维护不保证及时。
- 公开仓库重建为只含 v1.5.1 的干净历史；移除了缺少作者信息的 v1.5.0 版本和 1.3 及以前的历史资料。

### 验证
- `viewer-selftest` 276/0/0（新增关于入口 4 项）；`verify` 62/0/0；Gradle clean assembleDebug 成功。
- APK `release/BiliShelf-Viewer-v1.5.1.apk`：403,355 字节，SHA-256 `80c2391f2aba85fc9267044774e900599c4c54bd508ecb2a27fd8ee73488665e`，versionCode 8。
- v1.5.x 新增交互尚未真机确认，见 `docs/USER_GUIDE.md`。

## [1.4.0] - 2026-12-14

- 同步后台异步（设置页内联进度，不锁 UI），页级断点与继续/放弃；412 自动暂停、保留断点、仅手动继续；瞬态自动退避；同步与官方标签抓取可并行；备份会话开始轮换一次。
- 本地回退 APK：`backup/apk-archive/BiliShelf查看器-v1.4.0.apk`（私有，不随公开仓库分发）。
- 验证：viewer-selftest 233/0/0，verify 62/0/0；用户真机反馈通过。
