# 开发、测试与构建

## 1. 环境

- Windows + PowerShell；JDK 17（本机 `C:\Program Files\Zulu\zulu-17`；PATH 默认 java 可能是 25，构建必须显式设 `JAVA_HOME`）。
- Android SDK 34（本机 `D:\Android\Sdk`），Gradle 8.7（`D:\gradle\gradle-8.7\bin\gradle.bat`），Node.js 22+（本机实测 24.21.0），Chrome/Chromium（测试用）。
- `android/local.properties` 是机器私有配置，不入 Git；其他机器按 Android SDK 位置创建。
- 测试数据默认 `data/bilishelf-export-2026-12-13T11-57-24-681Z.json`（5.8MB，v1 真实导出，gitignore）；新克隆无此文件时需自备同 schema JSON，或通过测试脚本的第二个参数传入。

## 2. 改网页后的固定步骤

1. 修改 `app/bilishelf-viewer.html`（唯一网页源）。
2. 同步副本并确认哈希一致：

```powershell
Copy-Item '.\app\bilishelf-viewer.html' '.\android\app\src\main\assets\bilishelf-viewer.html' -Force
(Get-FileHash app\bilishelf-viewer.html -Algorithm SHA256).Hash
(Get-FileHash android\app\src\main\assets\bilishelf-viewer.html -Algorithm SHA256).Hash
```

3. 跑两条测试（都退出 0 才算过）：

```powershell
node tests/viewer-selftest.mjs
node tests/verify.mjs
```

- 当前基线：`viewer-selftest` **276 通过**（126 基线 + 50 同步 + 26 标签/导出 + 32 官方标签 + 38 v1.5 + 4 关于入口）；`verify` **62 通过/0 跳过**。`verify` 没有新增 v1.5 专项覆盖。
- `viewer-selftest` 会重写 `tests/viewer-selftest.last-run.json`（忽略）。测试使用临时 Chrome 配置，结束自动关闭；预期值来自原始 JSON 独立计算，不要通过改断言掩盖产品 bug。

## 3. 原生编译与 APK 构建

AGP 拒绝非 ASCII 工程路径。请保留源码在仓库，复制到纯 ASCII 暂存后构建：

```powershell
$env:JAVA_HOME='C:\Program Files\Zulu\zulu-17'
$env:Path="$env:JAVA_HOME\bin;"+$env:Path
robocopy .\android E:\android-build\bilishelf /MIR /XD build .gradle
& 'D:\gradle\gradle-8.7\bin\gradle.bat' -p 'E:\android-build\bilishelf' clean assembleRelease --console=plain --stacktrace
```

- robocopy 退出码 0–7 都可继续，≥8 才失败；若暂存目录不存在会由 robocopy 创建。
- 产物：`E:\android-build\bilishelf\app\build\outputs\apk\release\app-release.apk`（日常本机调试可用 `assembleDebug`，产物在 `apk\debug\app-debug.apk`）。
- 旧包如需本地回退，放 `backup/apk-archive/`（gitignore）；公开仓库只保留当前 `release/BiliShelf-Viewer-v<版本>.apk`（当前仅 v1.5.2）。
- 发布新版本前在 `android/app/build.gradle` 递增 `versionCode`，改 `versionName`。当前 versionCode 9 / `1.5.2`（debug 构建显示 `1.5.2-debug`）。
- **release 签名**：keystore 在 `android/keystore/bilishelf-release.jks`（gitignore，本地孤本，务必备份到仓库外；丢失则无法再覆盖升级）。密码在同目录 `keystore.properties`；`build.gradle` 自动读取，文件不存在时 release 不签名。debug 构建仍用本机 Debug 证书。不要把密钥/密码入库，提交时逐个文件 `git add`，禁止 `git add android/` 整目录。
- **换证书迁移**：release 证书与旧 Debug 包不同，Debug 版不能覆盖安装 release 包；先导出 JSON → 卸载旧版 → 装新包 → 导入。release 包之间同证书可覆盖升级。
- 早期版本有可用 `javac` 只编译 Java 的方式；Gradle 构建会实际编译全部源码，正常以 Gradle 为准。

## 4. 成品验收

构建产物先用 `aapt.exe dump badging` 核对：`package com.bilishelf.viewer`、versionCode/versionName、minSdk 26、targetSdk 34、权限仅 INTERNET + READ/ WRITE_EXTERNAL_STORAGE（maxSdkVersion=28）。

再核对：

- `apksigner.bat verify --verbose --print-certs <apk>`：v2 签名 true，release 包证书为 `CN=Rinshinoki, O=BiliShelf Viewer`（与旧 Debug 证书不同）；包含 `classes.dex/classes2.dex/classes3.dex`。
- APK 内 `assets/bilishelf-viewer.html` 的 SHA-256 与 `app/bilishelf-viewer.html` 相同。
- 当前 v1.5.2 APK：319,122 字节，SHA-256 `c87be0fc99db3bd78944ca9f18849c9fa0d0aec80cea003858811d78db0ce1df`；源码/内嵌 HTML `77c371c7e223f96597ef7c7aa7ad2f1e30d59e93c6e04cf0e5f7b7f5febe8c6d`。release 证书 SHA-256 `19d8c3b08c9ca9125de765817fc518087d312c6c8e9ceee3d1fb2c93b45259a2`；release 包为单 `classes.dex`（debug 包才是三个）。
- 完成状态：selftest + verify 退出 0、页面异常 0；新原生/范围/风控交互仍要在真机手动验证。

## 5. 真实坑位（尽量别踩）

- Java `String.matches()` 是整串匹配，域名校验写 `(.*\.)?hdslb\.com` 这类；JS 风格 `(^|\.)` 会拒绝子域名。
- 封面懒加载观察可见外框，不要观察隐藏 `img`。
- 启动后台任务后先调桥再开状态轮询，否则第一轮读到旧 idle。删除旧 UI 后 grep 全部引用（原来 `#syncProgressDialog` 残留会让初始化崩溃）。
- 恢复断点的显式续跑要清 `syncManualPause`、`syncPhase="running"`、`syncNextRunAt=0`；否则重启后的“继续上次同步”会被 `syncGate` 永久等待。
- `data.list == null` 是接口形态失败，不等于空收藏夹；`[]` 才是空。网页 `ok:true` 但缺 `folders` 数组按坏载荷处理。
- 同步范围由 web 调 `syncFavoritesScoped(scopeJson)`（唯一名），Java 还保留 `syncFavorites(String)` 重载；旧无参 `syncFavorites()` 必须仍可全量。同步写入必须串行：页面落库成功才 ack，整库替换使旧批/旧页代际作废。
- 官方标签默认（null/全选）包含未入夹视频，显式选择夹才用 `folderItems` 并集去重；0 选禁用，运行/等待/暂停时锁定范围。
- 风控弹窗只能对 running + 非手动 paused 且同阶段一次；手动暂停不弹；不能触发自动 resume。
- 多次增量 `assembleDebug` 曾留下 47KB 的 ZIP 空洞（APK 从约 402KB 涨到 450KB）；**交付前用 `gradle clean assembleDebug`**，再核对大小/条目/哈希。
- 多 dex 包不要只查 `classes.dex`；检查内嵌 assets/HTML 哈希，不能只看文件名。
- 改文档/目录不要改 `data/`、`backup/`、`reference/` 等私有或上游材料；代码/测试路径变更后要跑回归。
- 旧版中文长文档已移除，不要恢复或把它们作为新 agent 必读。

## 6. GitHub 发布前的开发事项

1. 增加根 `LICENSE`（MIT，保留上游 TLRK 版权），加 `THIRD_PARTY_NOTICES.md`（上游 MIT + ZXing Apache-2.0）；准备 `UPSTREAM.md`/README Credits。
2. 给开源贡献者准备不含私人数据的 v1 fixture（当前两条测试依赖本地 `data/`，新克隆无法直接跑）。
3. 将 `CHANGELOG.md` 纳入 Git（当前 `.git/info/exclude` 排除）或移除 README 链接。
4. 在干净仓库配置 CI/测试与 Release 页（release 签名自 v1.5.2 起已启用，keystore 本地保存）。
5. 详细要求与官方参考链接见 `docs/OPEN_SOURCE.md`。
