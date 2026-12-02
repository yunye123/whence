# Validation / 版本验证

## 0.2.0 安装包测试版 / Installer test build

0.2.0 尚未正式发布，Windows x64、macOS Intel 与 Apple 芯片的真实安装验收仍待完成。CI 构建和打包应用冒烟检查分别记录；不能把它们记为目标机器安装通过。旧提交的构建产物也不能替代修复后提交的验证。

0.2.0 has not been formally released. Real installation acceptance is pending for Windows x64, Intel Mac, and Apple silicon Mac. Record CI build and packaged-app smoke results separately; they do not establish successful installation on a target machine. Old artifacts do not validate a later fixed commit.

在对应系统运行 `npm run dist` 后，执行 `node studio/scripts/packaged-smoke.mjs` 检查解包后的真实应用。CI 的两个打包任务执行同一检查，并上传 `whence-windows-smoke` / `whence-macos-smoke` 报告。检查使用隔离资料目录，覆盖包内资源、视频解码、本地智能体链接、导出与跨资料目录恢复、重启持久化；不覆盖系统默认资料路径、安装器交互或系统首次启动批准。macOS 检查只启动 runner 原生架构的应用，另一架构仍需单独运行验收。

After `npm run dist` on the target OS, run `node studio/scripts/packaged-smoke.mjs` against the unpacked real application. Both packaging jobs run this check and upload `whence-windows-smoke` / `whence-macos-smoke` reports. The check uses isolated profiles for bundled resources, decoded video playback, local agent links, export and restoration into another profile, and restart persistence. It does not test the default profile path, installer interaction, or OS first-launch approval. The macOS check launches only the runner's native architecture; the other architecture still requires separate runtime acceptance.

每个平台验收应记录提交 SHA、Actions 运行编号、文件名与 SHA-256、系统版本、硬件架构、测试日期，以及以下结果。/ For each platform, record the commit SHA, Actions run, filename and SHA-256, OS version, hardware architecture, test date, and these outcomes:

- 下载后的安装与首次启动，包含实际 SmartScreen / Gatekeeper 提示。/ Installation and first launch from the downloaded file, including actual SmartScreen / Gatekeeper prompts.
- 示例画布、笔记、文稿版本、来源回查、本地图片视频、导出，以及退出重开后的内容与媒体恢复。/ Examples, notes, draft versions, source navigation, local images and videos, export, and content/media persistence after reopening.
- 从旧版本导出，在独立新资料目录导入并重启核对；旧资料保持可回退。/ Export from the old version, import into an independent new profile, and verify after restarting while retaining the old data for rollback.
- 分别核对源码、NSIS / dmg 与 Windows 目录包的数据目录；翻译密钥和本机工具设置不随画布迁移。/ Check source, NSIS / dmg, and Windows setup-folder profiles separately; translation keys and local-tool settings do not travel with canvas exports.
- NSIS / dmg 缺少可选媒体工具时给出可理解的提示；Windows 目录包另验随包工具。/ Check useful messages when optional media tools are absent from NSIS / dmg, and test the Windows folder's bundled tools separately.
- 升级、卸载和重新安装后的资料结果，先备份再测试。/ Record data behavior through upgrade, uninstall, and reinstall, with backups made before testing.

## v0.1.0 历史记录 / Historical validation

下面的 896 项通过、构建和桌面核心流程，是 tag `v0.1.0`（`2d8653f`）那一次的 Windows 记录，仅用于说明该版本的验证范围。

The 896 passing tests, the build, and the desktop core-flow check below are the Windows record for tag `v0.1.0` (`2d8653f`), retained only as evidence for that version.

Verified on Windows 11 with Node.js 24.20.0, using a fresh dependency installation in the standalone public source tree:

- `npm ci`: passed, including the official Electron runtime download and checksum verification. This machine required its existing network proxy for the download; proxy settings are not part of the repository.
- `npm run build`: TypeScript, frontend and native desktop build passed.
- `npm test`: 896 passed, 0 failed, 0 skipped.
- `npm run test:e2e`: passed in real Electron windows with isolated test data. Created a blank canvas; created and edited a note; edited a draft and restored a saved version; imported an image and video; verified decoded video frame advancement; exported through the native file writer; closed and reopened; checked exact content persistence and video playback after reopening. No observed window errors, unhandled rejections, page errors or console errors in this run.
- README screenshots were captured from this test workspace in light and dark mode.

Windows 11 / Node.js 24.20.0 下，独立源码目录的全新依赖安装、构建、896 项测试和真实桌面核心流程检查通过。桌面实测使用隔离资料，验证了笔记、文稿版本、图片视频、导出和重开恢复。截图来自该测试画布。

Scope: this is an MVP source release. These checks do not establish macOS/Linux support, real-world transcription accuracy, every video site's availability, or performance with very large canvases. Automated checks and visual self-review are not user acceptance or an external design award.

The public test suite excludes captured third-party article responses and private development orchestration fixtures. The public source begins with a clean history; local profiles, media libraries and internal evidence directories are not distributed.
