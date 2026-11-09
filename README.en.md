# 来处 whence

[简体中文](README.md)

whence is a local canvas for writers, video creators, and creative professionals: excerpts keep their source, so you can return to the original text or a video timestamp while writing, with no account and no cloud sync.

![whence in light mode: sources, excerpts, and drafts in one workspace](docs/images/canvas-light.png)

1. **Open an example canvas.** On the welcome screen, open “我写文章” (I write), “我做视频” (I make videos), or “我做创意” (I do creative work).
2. **Excerpt from a card and see the source.** Select text in the reading panel or video transcript, then use “摘录到画布” (Add excerpt to canvas). The excerpt keeps the original text or video time, and the card shows its source.
3. **Return to the original text or a video timestamp from the draft.** Follow a citation in the draft or “本稿来源” (Sources in this draft) back to the source. A video reference seeks to that time.

## What you can do

[Getting started](docs/GETTING_STARTED.en.md) · [Changelog](CHANGELOG.md)

This branch contains the **0.2.0 installer test build, not yet formally released**. The application UI is in **Simplified Chinese**. English documentation does not imply an English interface.

| Your work | What the canvas supports |
| --- | --- |
| Writing | Collect sources, extract passages, add your own notes, and write drafts with saved versions. |
| Video creation | Organize video and transcripts, extract passages by timestamp, and develop a script. |
| Creative work | Arrange images and notes, connect references, and organize groups into a moodboard. |

Core features include notes, drafts and saved versions, image and video references, source excerpts, connections and groups, and canvas saving and export. Some exports preserve an editable canvas; others deliver written work. See [Saving and exporting](docs/GETTING_STARTED.en.md#saving-and-exporting) for the differences.

The welcome screen offers three example canvases: “我写文章” (I write), “我做视频” (I make videos), and “我做创意” (I do creative work). You can also start with a blank canvas. Example transcripts are demonstration content, not evidence of speech recognition accuracy.

<details>
<summary>View the dark canvas</summary>

![whence in dark mode](docs/images/canvas-dark.png)

</details>

## Install and test

0.2.0 provides unsigned Windows x64 NSIS and separate macOS Intel and Apple silicon dmg packages. Download build artifacts from the [GitHub Actions](https://github.com/yunye123/whence/actions) run for the intended commit. A successful build does not establish successful installation. See [Getting started](docs/GETTING_STARTED.en.md#unsigned-installers) for first-launch prompts, data locations, and migration.

The NSIS / dmg packages produced by `npm run dist` do not include Python, FFmpeg, an OCR runtime, or speech models. The existing `npm run package:win` command builds a Windows folder with those tools included. The two package formats use different data locations; see [Windows setup folder](docs/GETTING_STARTED.en.md#windows-setup-folder).

## Run from source

Use **Node.js 24 LTS** with its bundled npm. After obtaining and extracting the source, open a terminal at the repository root, alongside `package.json`, and run these commands in order:

```sh
npm ci
npm run build
npm start
```

Development mode and tests also run from the repository root:

```sh
npm run dev
npm test
```

See [Validation](docs/VALIDATION.md) for the historical Windows 11 source-run record. Windows and macOS installation and first launch still need separate acceptance checks for 0.2.0; Linux remains unverified. These commands launch the source tree; `npm run build` only builds application files. See [Getting started](docs/GETTING_STARTED.en.md) for setup and your first canvas.

## Not yet verified on a new machine

- Video link downloads and automatic speech recognition are optional advanced workflows. Source and NSIS / dmg users need to provide Python 3.12, `yt-dlp`, `faster-whisper`, FFmpeg, ffprobe, and a local model; the Windows setup folder includes these components. Basic canvas use does not require these tools.
- The 0.2.0 installers and advanced workflows have not been verified end to end on fresh machines. Site login requirements, access restrictions, and link availability can prevent downloads. Not every site or link is guaranteed to work.

## Local use and MVP limitations

- Content is stored on your computer. No account is required. Cloud sync and collaboration are not included. English-to-Chinese translation is optional and calls an external API only after the desktop app is given an API key. See the [getting started guide](docs/GETTING_STARTED.en.md#optional-translate-english-into-chinese).
- Local saving is not an independent backup. Check the save status, export your canvas regularly, and verify that the export includes your media.
- Starting the desktop app again returns to the window that is already open. Read-only applies only to a second page from the same origin, such as two browser tabs on one workspace. Portable canvas files have size limits; use the desktop app's “另存完整画布目录” (Save a complete canvas directory) for large videos.

See [MVP limits](docs/GETTING_STARTED.en.md#mvp-limits) for capacity and workflow details.

## Source layout

```text
package.json       Root commands and dependencies
studio/
  src/             UI and canvas logic
  native/          Local services
  public/          Static assets
  tests/           Tests
  scripts/         Launch, build, and check scripts
electron/          Desktop and media processing support
shared/            Types only
docs/              Guides and screenshots
```

The code retains `field` identifiers and the `.field.json` extension for data compatibility. The product name is 来处 whence.

## License

Project source code is licensed under [MIT](LICENSE). Third-party fonts use the SIL Open Font License (OFL) and retain their own copyright and license notices; distributing them with whence does not relicense them under MIT. Other third-party dependencies retain their respective licenses. See [third-party notices](studio/THIRD_PARTY_NOTICES.txt) and [asset provenance](docs/ASSETS.md).
