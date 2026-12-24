# BiliShelf 手机查看器

> 非官方 Android 客户端，配套 [BiliShelf](https://github.com/TLRKFXE/BiliShelf)（MIT）使用。本应用不隶属 BiliShelf 上游或哔哩哔哩。
>
> 本项目**基于原项目 BiliShelf 的开源成果**；请支持原项目作者：欢迎给原仓库 Star、使用和反馈原项目，并通过原项目页面提供的官方渠道（包括其赞助方式，如有）支持原作者。本项目的赞助/捐赠声明不适用于原项目，也不代收任何款项。

把 BiliShelf 的 v1 收藏 JSON 导入 Android，在本地浏览、搜索、筛选收藏夹，复制 BV 号或唤起 B 站 App；也支持 B 站 App 扫码登录后**只读**同步收藏夹、本地自定义标签、导出 JSON 和官方标签批量抓取。收藏数据只保存在设备本地，不上传。

**当前版本：** `1.5.2` · versionCode 9 · Android 8.0+（minSdk 26，targetSdk 34）

**作者：** Rinshinoki · **仓库：** https://github.com/Rinshinoki/BiliShelf-Viewer

## 下载与安装

- 当前 APK：[release/BiliShelf-Viewer-v1.5.2.apk](release/BiliShelf-Viewer-v1.5.2.apk)
- GitHub Releases：https://github.com/Rinshinoki/BiliShelf-Viewer/releases
- 大小：319,122 字节；SHA-256：`c87be0fc99db3bd78944ca9f18849c9fa0d0aec80cea003858811d78db0ce1df`
- **从 v1.5.1 及更早的 Debug 签名包升级：不能直接覆盖安装**（签名证书已更换）。请先在旧版「设置 → 导出 JSON」备份收藏数据，卸载旧版，安装本 release 包，再导入 JSON 恢复。v1.5.2 及以后的 release 包之间可直接覆盖升级。
- 这是个人项目的 release 签名包（独立 keystore，非商店发布）；keystore 仅作者本地保存、不入仓库。若从 GitHub Releases 下载，请以对应页面的说明和 SHA-256 为准。

## 功能

- 导入 BiliShelf v1 JSON；本地 IndexedDB 存储，整库替换前保留一份旧库备份。
- 收藏夹/全部视频浏览、搜索、标签 AND、日期与失效筛选、排序、详情与封面。
- 列表和详情可直接复制 BV、打开 B 站或选择应用并设为默认。
- B 站 App 扫码登录；只读拉取收藏夹，可选择远端收藏夹并随断点保存范围。
- 本地自定义标签；导出与 PC 插件兼容的 v1 JSON。
- 官方标签批量抓取，可按本地收藏夹范围筛选；默认全部候选（含未入夹视频）。
- 同步后台异步、页级断点续跑；遇风控自动暂停并保留断点，手动继续，另有温和提醒。
- 设置页“关于”显示作者、项目仓库和上游地址；仓库地址可长按选中，另有复制按钮。

## 使用与隐私

1. 安装并打开后，用系统文件选择器导入 BiliShelf v1 导出 JSON。
2. 无需登录即可离线浏览、搜索和复制 BV；同步、标签抓取需要网络和 B 站登录。
3. 登录凭据（SESSDATA 等）只保存在应用私有 SharedPreferences；收藏 JSON 在本地 IndexedDB。
4. 应用仅访问 B 站登录/收藏/标签接口和 `hdslb.com` 封面；没有遥测、没有自有服务器。
5. 卸载应用会清除本地数据；请保留原始 JSON 或先导出。

完整操作见 [docs/USER_GUIDE.md](docs/USER_GUIDE.md)。

## 验证状态

- `node tests/viewer-selftest.mjs`：**276 通过 / 0 失败 / 0 页面异常**。
- `node tests/verify.mjs`：**62 通过 / 0 失败 / 0 跳过**（未覆盖 v1.5 新功能）。
- v1.5.2 已通过浏览器模拟、JDK 17 编译与 APK 静态验收；**v1.5.x 新增交互尚未完成真机手动验证**（清单在用户指南末尾）。

## 维护模式与赞助

- **功能冻结**：本项目定位为上游 BiliShelf 的手机端配套查看器，用于方便在手机上使用原项目的收藏夹管理与查看能力；**不会再开发更多功能**。后续仅进行与现有功能有关的缺陷修复/兼容性修复，不承诺接受新功能建议或功能类 PR。
- **不接受赞助**：本项目不接受也不寻求任何赞助、捐赠、打赏、商业合作或付费支持，没有赞助联系方式或收款渠道。上游 BiliShelf 作者如果提供赞助渠道，那是上游项目的安排，与本项目无关；请以其官方仓库说明为准。
- **维护预期**：本项目是个人项目，按现状提供，不对响应时间、更新频率、修复期限或兼容性作保证。

## 声明与维护

- 本项目是个人学习/自用性质的非官方 Android 客户端，**与 BiliShelf 上游作者及哔哩哔哩均无隶属、合作或背书关系**。BiliShelf、哔哩哔哩等名称/商标归其权利人所有。
- 本项目按“现状”提供，不附带任何明示或默示担保；使用、安装或依赖本项目产生的风险由使用者自行承担。
- **维护不保证及时**：Issue、Pull Request 可能长时间无人回复、不会处理或不会被合并；不承诺功能更新、修复期限或兼容性。请勿把本仓库当作有 SLA 的产品支持渠道。
- **权利通知/侵权下架**：若你认为本项目中的代码、文档、名称、图标或其他内容侵犯了你的合法权益，请通过 GitHub 联系 [@Rinshinoki](https://github.com/Rinshinoki) 或在 Issues 提交标注「侵权/下架」的说明，附具体文件/链接和权属依据。核实后会优先处理并删除相关内容。
- 本项目不包含官方私有数据或付费服务。若权利人、平台要求下架，我们会停止分发并删除相应内容。

## 从源码构建

需要 JDK 17、Android SDK 34、Gradle 8.7、Node.js 22+ 与 Chrome/Chromium（测试用）。

```powershell
Copy-Item '.\app\bilishelf-viewer.html' '.\android\app\src\main\assets\bilishelf-viewer.html' -Force
node .\tests\viewer-selftest.mjs
node .\tests\verify.mjs
```

Android 工程含中文路径时 AGP 会拒绝，构建前需复制到纯 ASCII 暂存目录（如 `E:\android-build\bilishelf`），设置 `JAVA_HOME` 指向 JDK 17 后执行 `gradle clean assembleRelease`（release 签名需本地 `android/keystore/`，新克隆无密钥时产物未签名；日常调试可用 `assembleDebug`）。完整步骤、验证和踩坑见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：架构、数据格式、原生桥与同步契约
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：开发环境、测试、构建、发布
- [docs/USER_GUIDE.md](docs/USER_GUIDE.md)：安装、操作、手动测试清单
- [docs/OPEN_SOURCE.md](docs/OPEN_SOURCE.md)：上游 MIT 许可与 GitHub 开源发布分析
- [AGENTS.md](AGENTS.md)：给后续 AI/开发者的精简接手入口
- [CHANGELOG.md](CHANGELOG.md)：版本变更
- [PRIVACY.md](PRIVACY.md) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md)
- [LICENSE](LICENSE) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## 来源与许可

- 上游 [TLRKFXE/BiliShelf](https://github.com/TLRKFXE/BiliShelf)，MIT，Copyright (c) 2026 TLRK；参考 commit `d49436f`。
- 本项目的同步接口、字段映射、节流策略和官方标签富化规则参考/移植自上游；原上游版权与许可保留。本项目整体以 [MIT](LICENSE) 发布（同时保留上游 `Copyright (c) 2026 TLRK` 与 `Copyright (c) 2026 Rinshinoki`）。
- 运行时依赖 ZXing core 3.5.3（Apache-2.0）；完整许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `LICENSES/`。
