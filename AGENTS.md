# AGENTS.md — BiliShelf 手机查看器接手入口

本文件是后续 AI/开发者的唯一必读入口，目标 <8 KB。详细内容按需查 `docs/`；旧版长日志已删除，不要恢复。

## 当前状态（2026-12-24）

- 项目：BiliShelf 手机查看器，非官方 Android WebView 客户端（配套上游 BiliShelf）。
- 版本：`1.5.2`，versionCode 9，minSdk 26，targetSdk 34，包名 `com.bilishelf.viewer`。**release 签名**（`CN=Rinshinoki, O=BiliShelf Viewer`，证书 SHA-256 `19d8c3b08c9ca9125de765817fc518087d312c6c8e9ceee3d1fb2c93b45259a2`），不再 debuggable。
- 最新 APK：`release/BiliShelf-Viewer-v1.5.2.apk`，319,122 字节，SHA-256 `c87be0fc99db3bd78944ca9f18849c9fa0d0aec80cea003858811d78db0ce1df`。源码/内嵌 HTML `77c371c7e223f96597ef7c7aa7ad2f1e30d59e93c6e04cf0e5f7b7f5febe8c6d`。
- Git：公开仓库 `https://github.com/Rinshinoki/BiliShelf-Viewer`；v1.5.2 提交 `9278987`（其后文档同步 `5da2917`），tag `v1.5.1`/`v1.5.2`，Release v1.5.2 为 Prerelease（附 APK）。历史干净，不含 v1.5.0/1.4 等旧提交。
- 回归基线：`viewer-selftest` 276/0/0，`verify` 62/0/0；JDK 17 + Gradle clean assembleRelease 通过。
- 真机：v1.4.0 及以前按用户反馈通过；**v1.5.x 新增交互尚未真机确认**。项目已功能冻结：**只修问题、不再开发新功能**。
- 安全审查（2026-12-24）：无高危；已修 release 签名、API/封面重定向每跳 https+域名白名单、WebView 禁 file/content、`__proto__` 展开防护、folderRemoteId 校验。MIT 合规审计：双方均合规，已补随文件版权头。
- 旧版 APK 本地保留：`backup/apk-archive/` 内 v1.4.0 与 v1.5.1（gitignore）；1.3 及以前和 1.5.0 旧包已删除。

## 按需阅读

1. [README.md](README.md)：用户入口、下载、边界、许可来源。
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：架构、数据结构、桥、同步/标签契约（改逻辑前读）。
3. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：测试、原生编译、构建、发布（动手前读）。
4. [docs/USER_GUIDE.md](docs/USER_GUIDE.md)：操作与真机待验清单（改 UI 前读）。
5. [docs/OPEN_SOURCE.md](docs/OPEN_SOURCE.md)：上游 MIT 许可、公开状态与仍需补齐的发布事项。

旧代码注释里的 `AGENTS.md 11.3/11.5/11.9` 是历史编号：分别对应 `docs/ARCHITECTURE.md` 的数据格式、原生桥、标签富化部分。

## 目录

```text
app/bilishelf-viewer.html        唯一网页源码（HTML/CSS/JS 单文件）
android/                         Java WebView 壳；assets 是网页副本，必须同哈希
tests/                           selftest / verify 及页面内断言
docs/                            4 份精简说明
data/                            私人原始 JSON，仅本地（gitignore）
backup/                          v1.4.0/v1.5.1 本地回退包（gitignore）
release/                         仅当前 v1.5.2 APK
reference/BiliShelf/             上游源码只读参考（gitignore；MIT）
android/keystore/                release 密钥+密码（gitignore，本地孤本，务必让用户备份到仓库外）
```

本机构建暂存：`E:\android-build\bilishelf`。源码唯一维护位置是仓库根。

## 不可破坏的约定

- 产品边界：本地查看 + B 站收藏夹**只读**同步 + 本地 custom 标签 + 导出 v1 JSON + 官方标签抓取 + 范围选择；不做双向回写、自动扫描、付费 AI/WebDAV。
- 数据只在本地：IndexedDB `BiliShelfViewer` / store `kv` 的 `current`、`backup`；凭据/断点在 App 私有 SharedPreferences。不要新增遥测或上传。
- 仅接受 `meta.version === 'v1'`；导入前完整校验；新库校验成功才原子替换并保留一份旧库；恢复备份用单事务交换。
- 全部视频包含孤儿视频，不能按标题去重（bvid 是自然键）；标签多选为 AND；UI 原始文本必须用 `textContent`/安全转义，URL 只允许 https B 站/hdslb。
- 网页唯一源是 `app/bilishelf-viewer.html`；改后必须复制到 `android/app/src/main/assets/bilishelf-viewer.html`，两文件 SHA-256 一致。
- `syncFavoritesScoped(scopeJson)` 是带范围同步的首选；旧无参 `syncFavorites()` = 全量；`syncStatus.scopeMediaIds` 与 `bili_sync_checkpoint.scopeMediaIds` 保留范围。
- 同步页先落库再 `syncPageAck` 才推进断点；恢复断点时用户显式续跑，必须清 `syncManualPause`、`syncPhase='running'`、`syncNextRunAt=0`（否则第一次继续会被 `syncGate` 卡住）。
- 风控 412：自动暂停 + 保留断点 + 只手动继续；不实现自动续跑。瞬态自动退避。
- 官方标签范围：`null/全选` 保留全量候选语义（含未入夹视频）；显式文件夹按 `folderItems` 并集去重；0 选禁用，运行/等待/暂停时锁定。
- 发布 APK 前递增 versionCode/versionName；旧包只存本地 `backup/apk-archive/`（gitignore），公开仓库只留当前版本。release 包之间同证书可覆盖升级；**旧 Debug 包→release 包必须导出 JSON→卸载→安装→导入**（证书不同）。keystore/密码绝不入库；提交逐个文件 add，禁 `git add android/`。

## 快速命令（仓库根）

```powershell
node tests/viewer-selftest.mjs
node tests/verify.mjs
Copy-Item '.\app\bilishelf-viewer.html' '.\android\app\src\main\assets\bilishelf-viewer.html' -Force
# JDK17 + Android SDK 34 + Gradle 8.7，先 robocopy 到 ASCII 暂存再 clean assembleRelease
# Git Bash 里 robocopy 参数要加 MSYS2_ARG_CONV_EXCL='*'，否则 /MIR 被转成路径
```

完整构建/验收命令、已知坑（Java matches、懒加载、增量 APK 空洞、clean build 等）见 `docs/DEVELOPMENT.md`。

## 仍需注意

- v1.5.x 真机待验：选夹同步、范围恢复、杀进程后一次继续、官方标签范围、风控提醒、列表刷新/旧壳回退、设置页关于入口与长按复制仓库地址。
- 未做的后期待办：风控到点自动续跑、Retry-After、后台保活。
- 公开仓库已设 `origin`；`LICENSE`（MIT，含 TLRK 与 Rinshinoki 版权）、第三方声明、隐私/安全/贡献指南已补齐。release keystore 已建（v1.5.2 起）；CI 与脱敏新截图仍未做（可选）。v1.5.2 已提交推送并建 Release；keystore 孤本仍待用户备份到仓库外。
- 功能冻结：不接受新功能；后续仅问题修复。不接受任何赞助。
- 不提交 `data/`、`backup/`、`reference/`、`android/local.properties`、`android/keystore/`、截图/构建缓存。`CHANGELOG.md` 已纳入 Git。
- 不把模拟测试说成真机通过；不要弱化测试断言来迎合结果。
- 工具/构建：PATH 默认 `java` 可能是 JDK25，必须显式设 `JAVA_HOME` 到 JDK17；Android SDK 在 `D:\Android\Sdk`，Gradle 8.7 在 `D:\gradle\gradle-8.7`。
- 提交前：`git diff --check`、测试通过、源码/assets 同哈希、APK 版本/证书/内嵌哈希一致、文档同步。
