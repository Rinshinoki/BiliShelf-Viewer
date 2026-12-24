# Third-Party Notices

This project is an unofficial Android companion for BiliShelf, built on the ideas, data formats, and parts of the implementation of the upstream MIT project. It is not affiliated with or endorsed by the upstream author or Bilibili.

## BiliShelf (upstream)

- Repository: https://github.com/TLRKFXE/BiliShelf
- Reference commit: `d49436f0e814b364349a052d169e70886b772c72`
- Copyright: Copyright (c) 2026 TLRK
- License: MIT — full text in [`LICENSES/BiliShelf-MIT.txt`](LICENSES/BiliShelf-MIT.txt)
- Derivative areas: v1 data format usage, sync API/field mapping and throttling strategy, official tag enrichment rules, and related UI ideas.

## ZXing Core 3.5.3

- Project: https://github.com/zxing/zxing
- Maven coordinate: `com.google.zxing:core:3.5.3` (used only to generate QR code images for login)
- License: Apache License 2.0 — full text in [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt)
- The dependency is fetched by Gradle at build time and is packaged into the APK; no source copy is maintained here.
- The core-3.5.3 jar ships no NOTICE file (verified from its META-INF); the attribution here satisfies Apache-2.0 section 4.

## Notes

All rights in the upstream and third-party materials remain with their respective owners. This notice is provided for attribution and does not imply endorsement.
