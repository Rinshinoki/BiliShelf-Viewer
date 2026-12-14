# Contributing

**This project is feature-frozen.** It is a mobile companion for BiliShelf; future maintenance is limited to bug fixes and compatibility fixes. New feature requests or feature Pull Requests are not planned to be accepted.

Bug-fix contributions and suggestions are welcome, but this is a personal project: Issues and Pull Requests may not be answered or merged promptly, and no roadmap/SLA is promised. This project does not accept sponsorship, donations or paid support.

## Before submitting

- Read [`AGENTS.md`](AGENTS.md) and [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).
- Keep the single-file web source and its Android asset copy in sync; do not weaken tests or include private collection data/credentials.
- Run `node tests/viewer-selftest.mjs` and `node tests/verify.mjs`; both must exit 0.
- Keep the upstream BiliShelf MIT attribution intact and add a short description of your change in the PR.

By submitting a contribution you confirm that you have the right to submit it and license it under this repository's MIT license (see [`LICENSE`](LICENSE)).
