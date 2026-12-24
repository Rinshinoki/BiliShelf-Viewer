# Privacy Policy / 隐私说明

Last updated: 2026-12-14

BiliShelf 手机查看器 is a local-first, unofficial Android client. It has no account system, no analytics, no crash telemetry and no server of its own. The developer does not receive your collection data or login credentials.

## Data stored on your device

- Imported BiliShelf v1 JSON, library data, local custom tags and the last backup are stored in the app's IndexedDB database `BiliShelfViewer`.
- Bilibili login state (e.g. SESSDATA, bili_jct, DedeUserID — only after you explicitly log in) is stored in app-private SharedPreferences. Sync checkpoints (including saved folder scope) and the default video-app setting are also local.
- Theme and other preferences are stored locally by the WebView; exported files are written where you choose or under the public Downloads/Pictures folders.
- No such data is sent to the developer. Android's `allowBackup` is false for this app.

## Network requests

Only when you use the relevant features the app contacts:

- `passport.bilibili.com` and `api.bilibili.com` for QR login, account/library/tag requests;
- cover-image hosts under `hdslb.com` to load images;
- Bilibili video pages only if you choose to open them.

Those requests go directly from your device to Bilibili and are subject to Bilibili's own terms and privacy policy. The project does not operate a proxy or receive a copy.

## Your choices

- You can use browsing, search and local tags without logging in or syncing.
- Export JSON at any time (Settings → 导出 JSON) to keep your own copy.
- Clear local data with “清空当前库与备份” or uninstall the app; uninstalling removes app-private data. Files you exported to Downloads/Pictures remain.
- Logging out clears stored Bilibili credentials; it does not delete your local collection.

## Contact

Privacy questions can be raised via the repository's GitHub Issues. This is a personal project maintained on a best-effort basis.

This app is provided "AS IS" without warranty of any kind (see LICENSE).
