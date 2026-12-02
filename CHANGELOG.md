# 更新记录 / Changelog

本文件记录开源版的功能范围与限制。/ This file records the scope and limitations of the open-source edition.

## 0.2.0（安装包测试版，未发布） / Installer test build, unreleased

### 中文

- 新增：未签名的 Windows x64 NSIS 安装包和 macOS x64、arm64 dmg。没有 Windows 受信任代码签名、Apple Developer ID 或公证，也没有应用内自动更新。构建产物用于测试，真实安装验收尚未完成。`npm run dist` 不含 Python、FFmpeg、OCR 运行环境或语音模型；已有的 `npm run package:win` 目录包继续保留。
- 资料目录：源码默认使用 `studio/.native-profile/`；NSIS / dmg 使用 Windows 的 `%APPDATA%\whence` 或 macOS 的 `~/Library/Application Support/whence`；Windows 目录包使用包内 `profile/`。它们不会自动合并，旧画布须先导出，再在新资料目录中验证导入与重启恢复。
- 修复：Windows 目录包从根 `package.json` 读取版本；输出目录的 `profile/` 已有内容时停止打包，避免重新构建清空用户资料。
- 修复：安装版和 Windows 目录包从固定的本机地址加载应用，让内置图片、视频、原生素材和智能体链接使用一致的来源。重启复用资料目录中的地址记录；记录丢失但已有数据库、端口占用或记录损坏时停止启动，保留原资料。
- 修复：完整画布目录保存、导出与重开包含同一卡片的全部图片及正文图片引用；独立副本同步重建图片身份。缺失素材时明确报错，避免生成不完整备份。
- 新增：同一篇图文的图片收在同一张卡片上，张数不设上限。网页和 X 按原来的顺序留下文字和图片。抖音、小红书的公开内容用页面自己给出的地址下载。
- 修复：逐字稿若大段重复「请不吝点赞 订阅 转发 打赏支持明镜与点点栏目」，会去掉这段提示后再转一次。
- 新增：桌面版导出可以复制一个本地链接。智能体打开链接就能看到怎么读取这张画布；使用者要求修改时，链接里也写着怎么把改动写回。读到的是来处里正在使用的画布，不会另存一份。来处要开着。图片和视频仍留在来处里。
- 新增：桌面版可以把笔记、摘录、文稿和逐字稿里的英语译成简体中文。原文保留，译文写在同一张卡片或同一句字幕上。密钥在侧栏「翻译密钥」里填写，加密保存在这台电脑上；也可以在启动前设置 `CANVAS_TRANSLATE_API_KEY`，可选 `CANVAS_TRANSLATE_BASE_URL` 与 `CANVAS_TRANSLATE_MODEL`。应用里保存的密钥优先。请求的做法改编自 Zara Zhang 的 [youtube-digest](https://github.com/zarazhangrui/youtube-digest)（MIT）。
- 新增：逐字稿译成中文后，可以在「原文」和「中文稿」之间切换，打开时停在中文稿。摘到画布时优先用中文；某一句还没有译文时仍用原文。
- 新增：侧栏「本机工具」可以填写这台电脑上的 Python、FFmpeg、ffprobe 和语音模型位置，并能检查是否找得到。保存后立刻用于下载和转写。画布、笔记、文稿、摘录、本地图片和视频、导出不用再配置。翻译仍在「翻译密钥」里填写。
- 新增：`npm run package:win` 做出 Windows 文件夹。对方双击「安装并检查」就会检查程序、语音转文字和识图。这些程序随文件夹带走，不用再逐项填写。翻译密钥可以以后再补。
- 修复：链接卡工具栏的“打开网页”在桌面版点了没有反应。桌面版会拦截页面自行打开新窗口，现在改为通过系统浏览器打开，失败时给出提示。
- 修复：内置示例画布里，文章卡与链接卡、视频卡与剧照互相压住的问题，现在卡片之间留有间距。
- 修复：欢迎页启动时偶发的 `ResizeObserver loop completed with undelivered notifications` 报错；新增冷启动回归测试（需先构建并预览，不属于 `npm test`）。
- 修复：用鼠标拖动框选画布时界面崩溃（“界面出了错 / Maximum update depth exceeded”）。框选扫到已保存的连线时，连线的选中状态被两处代码互相改写成死循环，现在只由一处维护；新增框选回归测试 `studio/tests/marquee-select.browser.mjs`（需先启动开发服务，不属于 `npm test`）。

### English

- Add: unsigned Windows x64 NSIS and macOS x64 / arm64 dmg packages. They have no trusted Windows code signature, Apple Developer ID, notarization, or in-app auto-update. Build artifacts are for testing; real installation acceptance is still pending. `npm run dist` does not include Python, FFmpeg, an OCR runtime, or speech models; the existing `npm run package:win` folder remains available.
- Data locations: source launches default to `studio/.native-profile/`; NSIS / dmg use `%APPDATA%\whence` on Windows or `~/Library/Application Support/whence` on macOS; the Windows setup folder uses its own `profile/`. These locations are not merged automatically. Export old canvases, then verify importing and reopening them in the new profile.
- Fix: the Windows setup folder reads its version from the root `package.json` and refuses to rebuild over a populated `profile/`, protecting user data from output cleanup.
- Fix: installations and Windows setup folders load the app from a stable local address, giving bundled images, video, native media, and agent links a consistent origin. Restarts reuse the profile's address record. Startup stops and retains data if that record is missing beside an existing database, invalid, or its port is occupied.
- Fix: saving, exporting, and reopening a complete canvas directory includes all card pictures and body image references. Independent copies remap picture identities consistently. Missing media causes an explicit error instead of an incomplete backup.
- Add: pictures from one post stay on a single card, with no count limit. Web articles and X posts keep images in their original order. Public Douyin and Xiaohongshu media download from the addresses the page itself provides.
- Fix: when a transcript repeats the fixed line "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目", that pass is discarded and the clip is transcribed again without the prompt.
- Add: desktop export can copy a local link. Opening it tells an agent how to read the canvas, and how to write changes back when the user asks for them. The link reads the canvas open in Whence and does not save a second copy. Whence needs to be open. Images and videos stay in Whence.
- Add: the desktop app can translate English in notes, excerpts, drafts, and transcripts into Simplified Chinese. The source stays in place, and the translation is stored on the same card or transcript line. Enter the key under “翻译密钥” in the sidebar; it is encrypted on this computer. `CANVAS_TRANSLATE_API_KEY` before launch still works, and `CANVAS_TRANSLATE_BASE_URL` and `CANVAS_TRANSLATE_MODEL` remain optional. A key saved in the app takes priority. The request behavior is adapted from Zara Zhang's [youtube-digest](https://github.com/zarazhangrui/youtube-digest) (MIT).
- Add: after a transcript is translated, it can switch between the original and the Chinese script, and it opens on the Chinese script. Excerpts placed on the canvas prefer the Chinese line; a line without a translation keeps its original sentence.
- Add: “本机工具” in the sidebar stores this computer’s Python, FFmpeg, ffprobe, and speech-model locations, and can check that they are found. Saving applies them to download and transcription immediately. The canvas, notes, drafts, excerpts, local images and videos, and export need no extra setup. Translation still uses “翻译密钥”.
- Add: `npm run package:win` builds a Windows folder. Double-clicking 「安装并检查」 checks the app, speech transcription, and image text. Those programs travel with the folder. The translation key can be added later.
- Fix: the "Open page" button on a link card did nothing in the desktop app, because the desktop shell blocks pages from opening windows themselves. It now opens in the system browser and shows a message if that fails.
- Fix: in the built-in example boards, the article card overlapped the link card, and the video card overlapped its stills. The cards now keep a gap.
- Fix: an occasional `ResizeObserver loop completed with undelivered notifications` error when the welcome screen starts. Added a cold-start regression test (it needs a build and preview first, so it is not part of `npm test`).
- Fix: dragging a selection box on the canvas crashed the app ("界面出了错" / "Maximum update depth exceeded"). When the box swept over a saved line, two pieces of code kept overwriting that line's selected state in a loop; it is now maintained in one place. Added a marquee-select regression test, `studio/tests/marquee-select.browser.mjs` (it needs the dev server running, so it is not part of `npm test`).

## 0.1.0 — MVP

### 中文

首个开源 MVP，面向文字工作者、视频博主与创意工作者。应用采用简体中文界面，提供中英文介绍与使用文档。

- 本地画布：笔记、图片、视频、连线与分组。
- 写作：文稿编辑、保存版本、插入参考与来源回查。
- 摘录：保留原文快照、来源与视频时间点，支持记录自己的理解。
- 保存与导出：本机保存、便携画布文件、桌面完整目录副本，以及 Markdown、脚本 PDF 和灵感板导出。
- 入门：文字、视频、创意三类示例画布。
- 可选媒体流程：视频链接下载、本机自动转写与逐字稿校对；需要额外工具和模型。
- 许可：项目源码 MIT；第三方字体 OFL，其他依赖保留各自许可。

**验证与限制：** Windows 11 已有实际运行验证；macOS、Linux 暂未验证。高级媒体流程尚未在全新机器上完成验证，不保证所有视频站点可用。当前没有账户、云同步、多人协作或云端 AI。容量与保存边界见[开始使用](docs/GETTING_STARTED.md#mvp-限制)。

### English

The first open-source MVP, for writers, video creators, and creative professionals. The application has a Simplified Chinese UI, with introductions and guides in Chinese and English.

- Local canvas: notes, images, videos, connections, and groups.
- Writing: draft editing, saved versions, references, and navigation back to sources.
- Excerpts: source snapshots, references, and video timestamps, with space for your own interpretation.
- Saving and export: local saving, portable canvas files, complete directory copies in the desktop app, Markdown, script PDFs, and moodboards.
- Onboarding: example canvases for writing, video, and creative work.
- Optional media workflows: video link downloads, local speech recognition, and transcript correction; additional tools and model files are required.
- Licensing: MIT for project source code; OFL for third-party fonts. Other dependencies retain their respective licenses.

**Verification and limits:** Windows 11 has been checked in actual use. macOS and Linux have not yet been verified. Advanced media workflows have not been verified on a fresh machine, and not every video site is guaranteed to work. Accounts, cloud sync, collaboration, and cloud AI are not included. See [Getting started](docs/GETTING_STARTED.en.md#mvp-limits) for capacity and saving limits.
