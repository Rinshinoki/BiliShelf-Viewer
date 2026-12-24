# 开源发布与合规说明

> 工程说明，不是法律意见。若商业化、大规模分发或涉及商标争议，请咨询专业律师。

公开仓库：<https://github.com/Rinshinoki/BiliShelf-Viewer>

## 1. 结论与上游许可

本项目可公开，但属于 **MIT 许可的派生项目**：上游 BiliShelf 使用 MIT，允许使用、复制、修改、合并、发布、分发、再许可和销售。条件是在副本或实质部分中保留版权声明与许可声明。

- 上游：<https://github.com/TLRKFXE/BiliShelf>，本地只读参考 `reference/BiliShelf`（不提交），参考 commit `d49436f0e814b364349a052d169e70886b772c72`，`Copyright (c) 2026 TLRK`，MIT。
- 本项目：同步接口、字段映射、节流策略与官方标签富化规则参考/移植自上游；不能移除上游署名或声称全为原创。
- 本仓库整体继续使用 MIT。根 [`LICENSE`](../LICENSE) 保留完整 MIT 文本、上游版权及本项目版权 `Copyright (c) 2026 Rinshinoki`。

## 2. 当前已落实

- [x] 根 `LICENSE`（MIT，含上游与本项目版权）。
- [x] `THIRD_PARTY_NOTICES.md` + `LICENSES/`：上游 MIT 原文与 ZXing core 3.5.3 的 Apache-2.0 全文（ZXing 只用于登录二维码生成）。
- [x] `README.md`：标题、非官方声明、功能、安装、隐私、构建、验证、许可、上游来源、GitHub 链接。
- [x] `PRIVACY.md`、`SECURITY.md`、`CONTRIBUTING.md`；README 包含侵权下架、维护不保证及时、功能冻结、不接受赞助等声明。
- [x] 功能冻结：定位为 BiliShelf 手机端配套查看器，不再加新功能，后续仅做问题/兼容性修复。
- [x] `CHANGELOG.md` 已纳入 Git（不再使用本地 exclude）。
- [x] 首次公开提交重建为干净历史：移除含私人邮箱和本地路径的旧提交，公开身份使用 GitHub noreply；旧记录不推送。
- [x] v1.5.1 设置页“关于”已显示作者、仓库地址和上游地址；仓库地址可长按选中，另有复制按钮。
- [x] 旧公开仓库（含 v1.5.0 提交/标签/资产）已删除并重建：新仓库只有 v1.5.1 的单提交历史，不提供旧版本 APK。
- [x] `.gitignore` 排除 `data/`、`backup/`、`reference/`、`android/local.properties`、`android/keystore/` 与测试生成物；未提交私人 JSON、备份、Keystore。

## 3. 使用前仍需知道

- v1.5.2 起发布 **release 签名 APK**（独立 keystore，`android/keystore/`，gitignore 本地孤本）并提供源码；不是商店版，不保证长期升级承诺。从旧 Debug 包升级需先导出 JSON → 卸载 → 安装 → 导入（证书不同无法覆盖安装）。
- 新版本若换签名，Android 无法直接覆盖安装，需先备份/导出数据；不要把 Keystore 或密码提交到仓库。
- v1.5.x 尚未真机确认；Release/README 只能写“浏览器/静态验收通过、真机待验”。
- 测试脚本默认读取 `data/` 下的私人 v1 JSON（已忽略）。新克隆若想跑测试，需要自备同 schema 导出 JSON 并放到 `data/` 或作为参数传入。
- 尚未提供当前版本脱敏截图、CI 工作流、GitHub Issue 模板；均为增强项，不是公开仓库的硬性前提。
- 上游/哔哩哔哩商标与名称归权利人；项目已反复标明非官方。若权利人要求下架，README 已提供 GitHub 联系与 Issue 下架渠道。
- B 站接口为第三方服务，可能变化或触发风控；本项目只读，不提供账号密码，只存用户本机扫码凭据。使用须遵守 B 站条款。

## 4. GitHub 发布设置

- 仓库：<https://github.com/Rinshinoki/BiliShelf-Viewer>，Public；默认分支 `main`；Issues 开，Wiki 关；Description 与 Topics 已设置。
- Description：`非官方 BiliShelf Android 客户端：本地浏览、只读同步、标签与导出；功能冻结，仅做问题修复`。
- Topics：`bilibili`、`android`、`webview`、`bilishelf`、`offline-first`、`privacy`。
- 已推送 `main` 与 tag `v1.5.1`，并创建 Release（Prerelease）：<https://github.com/Rinshinoki/BiliShelf-Viewer/releases/tag/v1.5.1>；附件 `BiliShelf-Viewer-v1.5.1.apk`，SHA-256 `80c2391f2aba85fc9267044774e900599c4c54bd508ecb2a27fd8ee73488665e`。
- v1.5.2（release 签名，安全加固+合规整改）已发布：main=`9278987`、tag `v1.5.2`、Release（Prerelease）<https://github.com/Rinshinoki/BiliShelf-Viewer/releases/tag/v1.5.2>；附件 `BiliShelf-Viewer-v1.5.2.apk`，SHA-256 `c87be0fc99db3bd78944ca9f18849c9fa0d0aec80cea003858811d78db0ce1df`。
- 可再补：2–3 张用合成/脱敏数据截的当前版本截图、公开 v1 测试 fixture、CI（selftest/verify/javac）、issue/PR 模板、英文摘要。

## 5. 给用户的说明

- GitHub 登录/授权已完成；旧公开仓库已删除并重建为只含 v1.5.1 的新仓库；main、tag v1.5.1 与 Release v1.5.1 已重新建立。
- App 内“关于”入口已在 v1.5.1 实现：地址显示为可选文本（长按可复制），另提供复制按钮，并展示作者、版本与上游链接。根 LICENSE/README 仍是许可与署名主体。

## 官方参考

- GitHub Docs — Licensing a repository: <https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository>
- GitHub Docs — About READMEs: <https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes>
- GitHub Docs — Managing releases: <https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository>
- GitHub Docs — Adding a security policy: <https://docs.github.com/en/code-security/getting-started/adding-a-security-policy-to-your-repository>
