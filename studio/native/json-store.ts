import fs from 'node:fs';
import path from 'node:path';

/** Read a plain JSON object from disk; missing, invalid, or non-object files return null. */
export function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Write JSON atomically via a per-process temp sibling so readers never observe partial state or stray temp files. */
export function writeJsonAtomic(file: string, value: unknown, options: { mode?: number } = {}): void {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(value), options.mode !== undefined ? { mode: options.mode } : undefined);
    fs.renameSync(temporary, file);
    if (options.mode !== undefined) {
      try { fs.chmodSync(file, options.mode); } catch { /* Windows may ignore POSIX modes. */ }
    }
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Temp file is already gone. */ }
    throw error;
  }
}
