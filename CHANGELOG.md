# 更新日志

当前公开仓库仅提供 v1.5.1 与本地保留的 v1.4.0 回退包记录。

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
