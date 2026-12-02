# Getting started with whence

[简体中文](GETTING_STARTED.md) · [Back to the introduction](../README.en.md)

This guide covers the **0.2.0 installer test build, not yet formally released**. The UI is in Simplified Chinese, so Chinese control labels are retained alongside English explanations. The Windows 11 source-run results belong to the [historical validation record](VALIDATION.md). Windows x64, macOS Intel, and Apple silicon still need separate 0.2.0 installation and first-launch acceptance checks. Linux and advanced media workflows on fresh machines remain unverified.

## 1. Set up and launch

Install Node.js 24 LTS with its bundled npm. Obtain the source and open a terminal at the root containing `package.json`, `studio/`, `electron/`, and `shared/`. Check your versions:

```sh
node --version
npm --version
```

Node should report `v24.x.x`. Run these commands in order, continuing only after the previous command succeeds:

```sh
npm ci
npm run build
npm start
```

`npm ci` installs dependencies from the lockfile and needs network access; the Electron download may also be affected by network restrictions. `npm run build` builds the application, and `npm start` opens the desktop window. `npm run build` itself is not an installer.

To work on the source, run this from the root:

```sh
npm run dev
```

To run the project tests:

```sh
npm test
```

Browser contract tests use Playwright's bundled Chromium unless `FIELD_TEST_CHANNEL` is set, in which case they use that channel. After `npm run build`, run `npm run test:e2e` for the real desktop core-flow check. It opens isolated test windows, uses localhost port 5198, and stores temporary data and reports in the ignored `studio/output/` directory.

`npm start` and `npm run dev` default to `studio/.native-profile/` for daily data. Use the `--user-data` launch argument to select another directory, for example `npm start -- --user-data /path/to/profile`. Export a backup before changing computers or replacing the source directory. After the first build, Windows users can also double-click `Start Whence.cmd` at the repository root; it still launches the source tree.

### Unsigned installers

This section covers the NSIS / dmg test packages produced by `npm run dist`. They contain the core canvas app but do not bundle Python, FFmpeg, an OCR runtime, or speech models. For a Windows folder with those tools included, see [Windows setup folder](#windows-setup-folder).

From the source root on Windows or macOS, run:

```sh
npm run dist
```

It builds the application, then writes the platform's files to `release/`:

| Build system | Output |
| --- | --- |
| Windows | NSIS installer, x64 only: `whence-0.2.0-win-x64.exe` |
| macOS | `whence-0.2.0-mac-x64.dmg` (Intel) and `whence-0.2.0-mac-arm64.dmg` (Apple silicon) |
| Linux | This command cannot produce these installers here; build on the matching system or download Actions artifacts. |

The packages have no trusted Windows code signature, Apple Developer ID, Apple notarization, or in-app auto-update. 0.2.0 is currently for testing and has no formal release; the existing `v0.1.0` tag and historical release remain unchanged.

Download and check:

1. Open [GitHub Actions](https://github.com/yunye123/whence/actions), then the **Build and test** run for the intended commit.
2. Check the commit SHA, run result, and the `package-windows` and `package-macos` jobs. A normal branch push may skip packaging, so the overall green status alone is insufficient.
3. Download `whence-windows` or `whence-macos` from that run's Artifacts, unzip it, and verify the version and architecture against the table. Both Mac files share one artifact. Old artifacts represent only their original code.
4. Record the commit SHA, run number, filename, and checksum before testing. A successful build establishes that files were produced; installation and first launch still require machine testing.

**First launch on macOS:** Download the dmg for your chip and drag 来处.app into Applications before opening it. If macOS blocks it because the developer cannot be verified, first confirm the source and file integrity. Follow [Apple's instructions](https://support.apple.com/en-us/102445): after trying to open the app, go to **System Settings → Privacy & Security → Open Anyway**, then confirm. Controls vary by macOS version, and managed computers may prohibit exceptions. If the alert reports damage or malware, or no override is available, retain the message, stop the acceptance check, and recheck the file or report it to the maintainer. Disabling system protection is not an installation step.

**First launch on Windows:** SmartScreen may display “Windows protected your PC” during installation or launch. After checking the source, use **More info → Run anyway** only when Windows offers those choices. [Organization policies may block proceeding](https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/available-settings), so installation cannot be promised on such machines. Record the actual prompt and outcome.

### Data locations and migration

The three launch methods use separate profiles, without automatic merging:

| Launch method | Default data location |
| --- | --- |
| Source: `npm start` / `npm run dev` | `studio/.native-profile/` inside the repository |
| 来处 installed through NSIS / dmg | Windows: `%APPDATA%\whence`; macOS: `~/Library/Application Support/whence` |
| Windows setup folder's `启动来处.cmd` | `profile/` inside that folder |

When launching an NSIS / dmg installation directly, `CANVAS_USER_DATA` can explicitly select another profile. The source launcher uses its `--user-data` argument; the Windows folder's launcher explicitly selects its own `profile/`. Check the launch method rather than assuming the same environment variable overrides every entry point.

`field`, `field://`, `.field.json`, and the IndexedDB name `field-creator-workspace` remain compatible. The profile directory and page origin also affect browser storage visibility, so preserving these identifiers does not establish that copying a database file is a complete migration.

Installations and Windows setup folders keep the local page's port in `desktop-origin.json` inside the profile, reusing it after restarts and upgrades. Preserve this file when backing up the whole profile; do not delete it or copy only `IndexedDB/`. If the port is occupied, the record is invalid, or a database exists without an address record, startup stops and keeps the data. Restore a complete backup or close the program occupying the port before retrying. Earlier test packages that used a `file://` page do not automatically migrate their database to the new local address. First produce and verify a reopenable export in the old version, then import it into an independent new profile.

To migrate:

1. Wait for saving to complete in the old version, then export each canvas you need. Use “便携画布文件” (Portable canvas file) for small canvases, or “另存完整画布目录” (Save a complete canvas directory) for large videos. Confirm the exports, quit the old app, and keep a separate backup of its profile.
2. Start the new version with an independent new profile and import or open the exported canvases. Do not let two app processes write to the same profile.
3. Verify notes, drafts and saved versions, source references, images, videos, and timestamps. Quit and reopen the new app, then confirm that content and media remain available before retiring old copies.
4. Configure the translation key and “本机工具” (Local tools) again in the new environment. Keys use operating-system encryption and tool paths belong to the old computer. Canvas export does not migrate these settings; copying a profile does not guarantee they work on another computer.

Back up before uninstalling, replacing an installation directory, or moving computers. If the first launch shows an empty canvas, check the profile location before overwriting any old data.

If an older directory export is missing image files, the fixed version refuses to open it as a complete canvas. Keep the original data and return to its workspace to create and verify a fresh backup; a missing file cannot be recovered from its reference alone.

If the Electron download fails, restore network access and retry with `npm run runtime:install`. When using a network proxy, ensure the terminal's Node.js process can also reach GitHub.

## 2. Start with an example canvas

Choose the welcome screen entry closest to your work:

| Entry | Try this first |
| --- | --- |
| 我写文章 — I write | Open a source, see how an excerpt is used in a draft, and follow it back. |
| 我做视频 — I make videos | Open the example transcript, click a timestamp, and inspect a reference in the script. |
| 我做创意 — I do creative work | Explore images and notes, move cards, and organize references into groups. |

The examples demonstrate interaction. Their transcripts are not results from a verified automatic transcription run. Choose “从空白画布开始” (Start with a blank canvas) when you are ready to make your own project.

## 3. Collect, excerpt, and write

1. **Collect sources.** Add notes, or import or drag in images, videos, TXT, and Markdown files. Text is imported as body content; layouts from formats such as Word are not preserved.
2. **Keep the source.** Select text in the reading panel or video transcript, then use “摘录到画布” (Add excerpt to canvas). Video excerpts keep timestamps; text excerpts keep a snapshot and source reference.
3. **Add your interpretation.** Write your observations in “我的理解” (My interpretation), then organize the material with connections and groups. Source text and your own interpretation remain separate.
4. **Develop a draft.** Create a draft, write, insert references, and save a version when you want to keep a particular stage. Autosaving and explicitly saving a version serve different purposes.
5. **Check the original.** Follow a reference or use “本稿来源” (Sources in this draft) to return to the source. Video references can locate the relevant timestamp. Use “返回文稿” (Return to draft) to resume writing.

A web link card stores only the URL and the text you pasted. It does not fetch the page body. Importing a public X post in the desktop app requests `api.fxtwitter.com`. Images are accepted only from `pbs.twimg.com`.

Later edits to a source or transcript do not automatically rewrite existing excerpt snapshots. A snapshot can remain after its source is removed, but the original material may no longer be available to revisit.

## Saving and exporting

Content is stored locally. Watch the save status: if saving fails, do not assume the current content has been backed up. Desktop and browser workspaces may be separate and do not automatically sync.

Open “导出” (Export) and choose an output for your purpose:

| Export option | Purpose and scope |
| --- | --- |
| 便携画布文件 — Portable canvas file (`.field.json`) | Keeps layout, connections, text, versions, and media within the size limits. Import it again to continue editing. |
| 另存完整画布目录 — Save a complete canvas directory | Saves a separate directory copy in the desktop app, suitable for large videos. The source media must be readable during export. |
| 文稿与参考资料 — Drafts and references (Markdown) | Exports drafts, notes, and excerpts with references as footnotes. It does not replace a complete canvas backup. |
| 分镜脚本 — Storyboard script (PDF) | Exports a selected draft as a script for reading, printing, or delivery. |
| 灵感板 — Moodboard (PNG / PDF) | Arranges images into a visual reference you can share. |

Check the success message and open the exported file. For a canvas backup, reopen it and confirm that text and key media can be read. A filename alone does not establish that the backup is complete. Confirm you have a usable copy before clearing application or browser data.

## Windows setup folder

The existing `npm run package:win` command remains available. On Windows it builds 来处 and places Python, FFmpeg, the speech model, and image-text recognition in `output/windows-setup/来处/`. Preparing it requires Node.js 24, network access for dependencies, and a usable model under `%USERPROFILE%\.cache\faster-whisper\large-v3`; the model is about 3 GB. This command creates a movable folder and is tested separately from the NSIS installer produced by `npm run dist`.

Give testers the whole folder. Double-clicking 「安装并检查.cmd」 checks the app, speech transcription, and image text, and creates a desktop shortcut if one is absent. The translation key can be entered later. Launching through 「启动来处.cmd」 stores canvases in the folder's `profile/`.

If the output's `profile/` already contains files, rebuilding stops. Close 来处, export and verify backups, then move the whole old 来处 folder elsewhere; do not clear `profile/` directly. The build-time self-check does not replace installation, media-feature, and restart-persistence checks on the target computer.

## Optional: video downloads and local transcription

Basic notes, writing, and canvas organization do not require Python. Video link downloads and automatic speech recognition need additional tools and use the desktop entry point.

| Dependency | Purpose |
| --- | --- |
| Python 3.12 | Runs download and transcription tools. |
| `yt-dlp` | Retrieves media from video links. |
| `faster-whisper` | Performs local speech recognition. |
| FFmpeg and ffprobe | Process media and inspect its metadata. Both executables are required. |
| A local Whisper model | Supplies the model files for transcription. These are not included in the source repository. |

Python packages must be installed in the environment the application actually uses. Set the locations under “本机工具” in the sidebar. Saving takes effect immediately and does not require a restart. A blank field uses the environment variable below; if that is also unset, the computer’s default location is used. Set environment variables before launch:

| Variable | What it points to |
| --- | --- |
| `CANVAS_PYTHON` | The Python executable. |
| `CANVAS_FFMPEG` | The FFmpeg executable. |
| `CANVAS_FFPROBE` | The ffprobe executable. |
| `CANVAS_MODEL` | A local model directory compatible with `faster-whisper`. |

For source or NSIS / dmg runs with no saved Local tools settings, no variables above, and no `CANVAS_RUNTIME`, Windows uses the AppData defaults for Python 3.12, FFmpeg, and ffprobe. macOS and Linux use `python3`, `ffmpeg`, and `ffprobe`; the model directory defaults to `~/.cache/faster-whisper/large-v3`. The Windows setup folder uses its bundled `runtime/`. Non-Windows systems are no longer blocked by a hard-coded `.exe` path. That does not mean video download or transcription has been verified on macOS or Linux.

The source and NSIS / dmg test packages need these dependencies installed and configured separately: `npm ci` does not install Python tools or download a model. The Windows setup folder uses its bundled components. Model size, processing speed, and available compute devices depend on your environment. This workflow has not yet been verified end to end on a fresh machine.

Once configured, submit a link through “导入 → 视频链接” (Import → Video link), then follow the interface to download and transcribe. Review and correct automatically recognized text. You can also organize existing subtitles. Downloads contact the source site; login requirements, access restrictions, expired links, or deleted content can prevent retrieval. Not every site is guaranteed to work. If a download fails, keep the source link and check the reason shown on its task card.

## Optional: translate English into Chinese

English in notes, excerpts, drafts, and video transcripts can be translated into Simplified Chinese in the desktop app. The source stays where it is. The translation is stored on the same card or the same transcript line. Opening the app in a browser does not offer this. After a transcript is translated, it can switch between the original and the Chinese script, and it opens on the Chinese script. Excerpts placed on the canvas prefer the Chinese line; a line without a translation keeps its original sentence.

Open “翻译密钥” at the bottom of the sidebar, enter the API key, and save. The key is encrypted with the operating system and kept in this computer’s 来处 profile. It is not written into a canvas or an export. Saving does not require a restart. Leave the address and model empty to use the defaults below.

The environment variables still work when nothing has been saved in the app. A key saved in the app takes priority.

| Variable | Purpose |
| --- | --- |
| `CANVAS_TRANSLATE_API_KEY` | Used when no key has been saved in the app. |
| `CANVAS_TRANSLATE_BASE_URL` | Optional. Defaults to `https://api.deepseek.com`. A full URL that already ends in `/chat/completions` is also accepted, and the same value can be entered under “翻译密钥”. Do not put the key in the URL. |
| `CANVAS_TRANSLATE_MODEL` | Optional. Defaults to `deepseek-v4-flash`. It can also be entered under “翻译密钥”. |

The values below are placeholders. Do not commit a real key:

```sh
export CANVAS_TRANSLATE_API_KEY="your-key"
export CANVAS_TRANSLATE_BASE_URL="https://api.deepseek.com"
export CANVAS_TRANSLATE_MODEL="deepseek-v4-flash"
```

Windows PowerShell:

```powershell
$env:CANVAS_TRANSLATE_API_KEY="your-key"
```

English content shows “译成中文”. A partial translation offers “继续翻译”. A finished translation can be requested again with “重新翻译”. Chinese content does not show the button. An excerpt keeps its English snapshot. When the card has no separate “我的理解”, the card shows “译文”. If the key is missing or the request fails, the source stays unchanged and the reason is shown.

## MVP limits

- No accounts, cloud sync, or collaboration. English-to-Chinese translation is optional and calls out only after the desktop app is given an API key. There is no built-in cloud account. Automatic speech recognition is optional local processing.
- Starting the desktop app again returns to the window that is already open. Read-only applies only to a second page from the same origin, for example two browser tabs on the same workspace: the later page is read-only. Close the page that is editing, then reload the other page before editing.
- Up to 500 cards and 1,500 connections per canvas, 100 canvases per workspace, and 100 saved versions per draft.
- Portable canvas files are limited to 96 MiB, with up to 64 MiB per media item and 68 MiB of total binary media. These are portable file limits, not universal limits on all media. Use complete directory export in the desktop app when needed.
- TXT / Markdown imports are limited to 100,000 characters and 1 MB. Groups organize the canvas; they are not permanent nested grouping entities.
- Transcript correction works on sentence segments and does not provide word-level timing edits. Check speech recognition accuracy against your actual material.

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| `node` or `npm` is not found | Finish installing Node.js, reopen the terminal, and check the versions. |
| `npm ci` fails | Confirm the repository root, Node 24, and network access for dependency downloads. Keep the actual error output. |
| `npm start` fails | Confirm that `npm run build` succeeded, then inspect the terminal error. |
| The canvas is read-only | Check whether another browser tab has the same workspace open. Starting the desktop app again returns to the existing window. |
| Downloads or transcription fail | Open “本机工具” in the sidebar, fill in Python, FFmpeg, ffprobe, and the speech-model directory, then choose “检查”. Also read the reason on the task card. |
| English translation fails | Check that a key is saved under “翻译密钥”, or that the environment variable was set before launch, and that the base URL, model, and the reason shown in the interface are right. Do not send the key to anyone. |
| Portable export exceeds its limit | Use “另存完整画布目录” in the desktop app and confirm that the media is still readable. |

When reporting a problem, include the version, operating system, steps, expected result, and actual error. Remove personal paths, private content, and credentials from screenshots and logs.
