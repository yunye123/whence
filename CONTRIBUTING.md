# Contributing / 参与贡献

欢迎提交问题和改进。请用中文或英文描述复现步骤、预期与实际结果，并注明系统和版本。附截图前请移除个人画布内容。

Issues and pull requests in Chinese or English are welcome. Include your OS, version, reproduction steps, and expected and actual behavior. Remove personal content from screenshots.

Use Node.js 24. Run `npm ci`, `npm test`, and `npm run build` from the repository root. Use `npm run dev` for the desktop development window. `npm run build` is not an installer; `npm run dist` builds the unsigned Windows or macOS package on that operating system. Make focused changes and verify affected user flows in the app. Commit neither local profiles nor media libraries.

Keep the root and `studio/package.json` versions and the lockfile metadata aligned. 0.2.0 is an installer test build pending release. `npm run dist` does not bundle the optional Python, FFmpeg, OCR runtime, or speech models. The existing `npm run package:win` builds a separate Windows folder with those tools and refuses to overwrite a populated output `profile/`; preserve that behavior.

Record the commit SHA, workflow run, filenames, and checksums for each tested artifact. CI build or packaged-app smoke results do not replace installing the downloaded files and checking first launch, core workflows, migration, and persistence on Windows x64, Intel Mac, and Apple silicon Mac. Keep historical evidence separate from current results in [Validation](docs/VALIDATION.md).

Keep `field` storage keys, the `field://` scheme and export format identifiers compatible with existing data. The public name is 来处 / whence. Original contributions are licensed under MIT; preserve third-party notices and font licenses.
