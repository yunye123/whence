/** Opens desktop settings dialogs from anywhere; App binds these while on screen. */
let openMediaTools = () => {};
let openTranslationSettings = () => {};

export function bindMediaToolsOpener(open: () => void): void { openMediaTools = open; }
export function requestMediaTools(): void { openMediaTools(); }
export function bindTranslationSettingsOpener(open: () => void): void { openTranslationSettings = open; }
export function requestTranslationSettings(): void { openTranslationSettings(); }
