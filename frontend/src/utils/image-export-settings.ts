import { reactive } from "vue";

export type PathDisplayMode = "relative" | "absolute" | "hidden";

export interface ImageExportSettings {
  showModel: boolean;
  showUserMessages: boolean;
  pathDisplay: PathDisplayMode;
}

export const DEFAULT_IMAGE_EXPORT_SETTINGS: ImageExportSettings = {
  showModel: true,
  showUserMessages: true,
  pathDisplay: "relative",
};

export const IMAGE_EXPORT_SETTINGS_STORAGE_KEY = "agent-observatory.image-export-settings";
export const HIDDEN_PATH_LABEL = "[path]";

const PATH_DISPLAY_MODES: readonly PathDisplayMode[] = ["relative", "absolute", "hidden"];
const POSIX_HOME_RE = /^\/(?:Users|home)\/([^/\\]+)(\/.*)?$/;
const WINDOWS_HOME_RE = /^[A-Za-z]:[\\/]Users[\\/]([^/\\]+)([\\/].*)?$/i;
const URL_PATTERN_SOURCE = String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'\x60]+`;
const PATH_BOUNDARY = "(^|[^A-Za-z0-9_.\\-/\\\\:])";
const HIDDEN_POSIX_CHAR = /[^\/\\\s"'`<>()\[\]{},;:|&>]/.source;
const HIDDEN_ESCAPED_CHAR = String.raw`\\[^\n]`;
const HIDDEN_POSIX_SEGMENT = `(?:${HIDDEN_POSIX_CHAR}|${HIDDEN_ESCAPED_CHAR})+`;
const HIDDEN_WINDOWS_SEGMENT = /[^\\\/\s"'`<>()\[\]{},;:|?*&]+/.source;
// Unquoted spaces are ambiguous with separate shell arguments, so only join words that look like directory names.
const HIDDEN_SPACED_WORD = /[A-Z0-9_\u0080-\uFFFF][^\s\/\\"'`<>()\[\]{},;:.|&>]+/.source;
const HIDDEN_WINDOWS_SPACED_WORD = /[A-Z0-9_\u0080-\uFFFF][^\s\\\/"'`<>()\[\]{},;:.|?*&]+/.source;
const HIDDEN_DIRECTORY_SEGMENT = `(?:${HIDDEN_POSIX_SEGMENT}|${HIDDEN_SPACED_WORD}(?: ${HIDDEN_SPACED_WORD})*)`;
const HIDDEN_WINDOWS_DIRECTORY_SEGMENT = `(?:${HIDDEN_WINDOWS_SEGMENT}|${HIDDEN_WINDOWS_SPACED_WORD}(?: ${HIDDEN_WINDOWS_SPACED_WORD})*)`;
const HIDDEN_POSIX_PATH_SOURCE = `${PATH_BOUNDARY}(\\/(?:${HIDDEN_DIRECTORY_SEGMENT}\\/)*${HIDDEN_POSIX_SEGMENT}\\/?)`;
const HIDDEN_WINDOWS_PATH_SOURCE = `(^|[^A-Za-z0-9_])([A-Za-z]:[\\\\/](?:${HIDDEN_WINDOWS_DIRECTORY_SEGMENT}[\\\\/])*${HIDDEN_WINDOWS_SEGMENT}[\\\\/]?)`;
const HIDDEN_POSIX_HOME_RELATIVE_SOURCE = `${PATH_BOUNDARY}(~\\/(?:${HIDDEN_DIRECTORY_SEGMENT}\\/)*${HIDDEN_POSIX_SEGMENT}\\/?)`;
const HIDDEN_WINDOWS_HOME_RELATIVE_SOURCE = `${PATH_BOUNDARY}(~[\\\\/](?:${HIDDEN_WINDOWS_DIRECTORY_SEGMENT}[\\\\/])*${HIDDEN_WINDOWS_SEGMENT}[\\\\/]?)`;
const HIDDEN_POSIX_CWD_CHILD_SOURCE = `[\\\\/](?:${HIDDEN_DIRECTORY_SEGMENT}[\\\\/])*${HIDDEN_POSIX_SEGMENT}\\/?`;
const HIDDEN_WINDOWS_CWD_CHILD_SOURCE = `[\\\\/](?:${HIDDEN_WINDOWS_DIRECTORY_SEGMENT}[\\\\/])*${HIDDEN_WINDOWS_SEGMENT}[\\\\/]?`;
const POSIX_HOME_FOLD_SOURCE = `${PATH_BOUNDARY}(\\/(?:Users|home)\\/[^/\\\\\\s"'\\x60<>()\\[\\]{},;:]+)`;
const WINDOWS_HOME_FOLD_SOURCE = `${PATH_BOUNDARY}([A-Za-z]:[\\\\/]Users[\\\\/][^/\\\\\\s"'\\x60<>()\\[\\]{},;:]+)([\\\\/])?`;

export interface PathTextEdit {
  start: number;
  end: number;
  replacement: string;
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function sanitizeImageExportSettings(value: unknown): ImageExportSettings {
  const next: ImageExportSettings = { ...DEFAULT_IMAGE_EXPORT_SETTINGS };
  if (!value || typeof value !== "object") return next;
  const record = value as Record<string, unknown>;
  if (typeof record.showModel === "boolean") next.showModel = record.showModel;
  if (typeof record.showUserMessages === "boolean") next.showUserMessages = record.showUserMessages;
  if (
    typeof record.pathDisplay === "string" &&
    (PATH_DISPLAY_MODES as readonly string[]).includes(record.pathDisplay)
  ) {
    next.pathDisplay = record.pathDisplay as PathDisplayMode;
  }
  return next;
}

export function readImageExportSettings(storage: Storage | null = resolveStorage()): ImageExportSettings {
  if (!storage) return { ...DEFAULT_IMAGE_EXPORT_SETTINGS };
  try {
    const raw = storage.getItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_IMAGE_EXPORT_SETTINGS };
    return sanitizeImageExportSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_IMAGE_EXPORT_SETTINGS };
  }
}

export function writeImageExportSettings(
  settings: ImageExportSettings,
  storage: Storage | null = resolveStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeImageExportSettings(settings)));
    return true;
  } catch {
    return false;
  }
}

const settingsState = reactive<ImageExportSettings>(readImageExportSettings());
let hasUnpersistedSettings = false;

function syncSettingsFromStorage(): void {
  // In-memory choices stay authoritative after a failed write or reset so a remount cannot revert them.
  if (hasUnpersistedSettings) return;
  const storage = resolveStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY);
    Object.assign(
      settingsState,
      raw ? sanitizeImageExportSettings(JSON.parse(raw)) : { ...DEFAULT_IMAGE_EXPORT_SETTINGS },
    );
  } catch {
    Object.assign(settingsState, { ...DEFAULT_IMAGE_EXPORT_SETTINGS });
  }
}

export function updateImageExportSettings(patch: Partial<ImageExportSettings>): ImageExportSettings {
  const next = sanitizeImageExportSettings({ ...settingsState, ...patch });
  Object.assign(settingsState, next);
  hasUnpersistedSettings = !writeImageExportSettings(next);
  return next;
}

export function resetImageExportSettings(): void {
  Object.assign(settingsState, { ...DEFAULT_IMAGE_EXPORT_SETTINGS });
  const storage = resolveStorage();
  let cleared = false;
  if (storage) {
    try {
      storage.removeItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY);
      cleared = true;
    } catch {
      cleared = false;
    }
  }
  hasUnpersistedSettings = !cleared;
}

export function useImageExportSettings() {
  syncSettingsFromStorage();
  return {
    settings: settingsState,
    updateImageExportSettings,
    resetImageExportSettings,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTrailingSeparators(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^[\\/]+$/.test(trimmed)) return trimmed[0];
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}${trimmed.includes("\\") ? "\\" : "/"}`;
  }
  return trimmed.replace(/[\\/]+$/, "");
}

function pathBasename(value: string): string {
  const trimmed = stripTrailingSeparators(value);
  if (!trimmed) return "";
  if (trimmed === "/" || /^[A-Za-z]:[\\/]$/.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : trimmed;
}

function foldHomePath(value: string): string | null {
  const posix = POSIX_HOME_RE.exec(value);
  if (posix) return `~${posix[2] ?? ""}`;
  const win = WINDOWS_HOME_RE.exec(value);
  if (win) {
    if (!win[2]) return "~";
    return `~/${win[2].slice(1).replace(/\\/g, "/")}`;
  }
  return null;
}

function cwdPattern(cwd: string): string {
  return cwd
    .split(/([\\/]+)/)
    .filter((part) => part.length > 0)
    .map((part) => (/^[\\/]+$/.test(part) ? "[\\\\/]" : escapeRegExp(part)))
    .join("");
}

export function formatExportCwd(
  cwd: string | null | undefined,
  mode: PathDisplayMode = "relative",
): string {
  if (!cwd) return "";
  if (mode === "hidden") return "";
  if (mode === "absolute") return cwd;
  const normalized = stripTrailingSeparators(cwd);
  if (!normalized) return "";
  return foldHomePath(normalized) ?? pathBasename(normalized);
}

function trimTrailingPunctuation(value: string, end: number): number {
  let trimmed = end;
  while (trimmed > 0 && /[.,;:!?]/.test(value[trimmed - 1])) trimmed -= 1;
  return trimmed;
}

function collectOutsideUrls(text: string, collect: (segment: string, offset: number) => void): void {
  const pattern = new RegExp(URL_PATTERN_SOURCE, "gi");
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) collect(text.slice(lastIndex, match.index), lastIndex);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) collect(text.slice(lastIndex), lastIndex);
}

function collectOutsideUrlEdits(
  text: string,
  createEdits: (segment: string) => readonly PathTextEdit[],
): PathTextEdit[] {
  const edits: PathTextEdit[] = [];
  collectOutsideUrls(text, (segment, offset) => {
    for (const edit of createEdits(segment)) {
      if (edit.end <= edit.start) continue;
      edits.push({
        start: offset + edit.start,
        end: offset + edit.end,
        replacement: edit.replacement,
      });
    }
  });
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  return edits;
}

function collectRegexEdits(
  text: string,
  source: string,
  flags: string,
  build: (match: RegExpExecArray, sourceText: string) => PathTextEdit | null,
): PathTextEdit[] {
  const pattern = new RegExp(source, flags);
  const edits: PathTextEdit[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    const edit = build(match, text);
    if (edit && edit.end > edit.start) edits.push(edit);
  }
  return edits;
}

function applyEditsToSegments(segments: readonly string[], edits: readonly PathTextEdit[]): string[] {
  if (!edits.length) return [...segments];
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const output: string[] = [];
  let segmentStart = 0;
  for (const segment of segments) {
    const segmentEnd = segmentStart + segment.length;
    let localCursor = 0;
    let value = "";
    for (const edit of sorted) {
      if (edit.end <= segmentStart) continue;
      if (edit.start >= segmentEnd) break;
      const localStart = Math.max(edit.start, segmentStart) - segmentStart;
      const localEnd = Math.min(edit.end, segmentEnd) - segmentStart;
      if (localStart > localCursor) value += segment.slice(localCursor, localStart);
      if (edit.start >= segmentStart && edit.start < segmentEnd) value += edit.replacement;
      localCursor = Math.max(localCursor, localEnd);
    }
    if (localCursor < segment.length) value += segment.slice(localCursor);
    output.push(value);
    segmentStart = segmentEnd;
  }
  return output;
}

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:/.test(value);
}

function cwdFlags(cwd: string): string {
  return isWindowsPath(cwd) ? "gi" : "g";
}

function isHiddenQuotedPath(value: string, cwd: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false;
  if (value.startsWith("//")) return false;
  if (value.startsWith("/") && value.length > 1) return true;
  if (value.startsWith("~/") || value.startsWith("~\\")) return true;
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  if (!cwd) return false;
  const windowsCwd = isWindowsPath(cwd);
  const candidate = windowsCwd ? value.toLowerCase() : value;
  const normalizedCwd = windowsCwd ? cwd.toLowerCase() : cwd;
  return (
    candidate === normalizedCwd ||
    candidate.startsWith(`${normalizedCwd}/`) ||
    candidate.startsWith(`${normalizedCwd}\\`)
  );
}

function quotedHiddenEdits(segment: string, cwd: string): PathTextEdit[] {
  const edits: PathTextEdit[] = [];
  for (let index = 0; index < segment.length; index += 1) {
    const quote = segment[index];
    if (quote !== "\"" && quote !== "'" && quote !== "`") continue;
    if (quote === "'" && index > 0 && /[A-Za-z0-9]/.test(segment[index - 1])) continue;
    let close = index + 1;
    while (close < segment.length && segment[close] !== "\n") {
      if (segment[close] === quote) {
        const apostrophe = quote === "'" && /[A-Za-z0-9]/.test(segment[close + 1] ?? "");
        if (!apostrophe) break;
      }
      close += 1;
    }
    if (close >= segment.length || segment[close] !== quote) continue;
    const inner = segment.slice(index + 1, close);
    const trimmed = inner.trim();
    if (trimmed && isHiddenQuotedPath(trimmed, cwd)) {
      const leading = inner.length - inner.trimStart().length;
      const start = index + 1 + leading;
      edits.push({ start, end: start + trimmed.length, replacement: HIDDEN_PATH_LABEL });
    }
    index = close;
  }
  return edits;
}

function hiddenPatternEdits(segment: string, source: string, flags: string): PathTextEdit[] {
  return collectRegexEdits(segment, source, flags, (match, sourceText) => {
    const lead = match[1].length;
    const start = match.index + lead;
    const end = trimTrailingPunctuation(sourceText, match.index + match[0].length);
    if (end <= start) return null;
    return { start, end, replacement: HIDDEN_PATH_LABEL };
  });
}

function hiddenCwdEdits(segment: string, cwd: string): PathTextEdit[] {
  if (!cwd) return [];
  const source = `${PATH_BOUNDARY}(${cwdPattern(cwd)})(?=$|[\\\\/]|[\\s"'\\x60<>()\\[\\]{},;:])`;
  // Windows backslashes are separators, while POSIX backslashes can escape spaces inside a child path.
  const childSource = isWindowsPath(cwd) ? HIDDEN_WINDOWS_CWD_CHILD_SOURCE : HIDDEN_POSIX_CWD_CHILD_SOURCE;
  // Windows cwd prefixes compare case-insensitively, while child directory words keep case-sensitive matching.
  const childPattern = new RegExp(childSource, "y");
  return collectRegexEdits(segment, source, cwdFlags(cwd), (match, sourceText) => {
    const lead = match[1].length;
    const start = match.index + lead;
    let end = match.index + match[0].length;
    childPattern.lastIndex = end;
    const child = childPattern.exec(sourceText);
    if (child) end += child[0].length;
    end = trimTrailingPunctuation(sourceText, end);
    if (end <= start) return null;
    return { start, end, replacement: HIDDEN_PATH_LABEL };
  });
}

function cwdChildEdits(segment: string, cwd: string): PathTextEdit[] {
  if (!cwd) return [];
  const source = `${PATH_BOUNDARY}(${cwdPattern(cwd)})[\\\\/](?=[^\\s"'\\x60<>()\\[\\]{},;:])`;
  return collectRegexEdits(segment, source, cwdFlags(cwd), (match) => ({
    start: match.index + match[1].length,
    end: match.index + match[0].length,
    replacement: "",
  }));
}

function cwdExactEdits(segment: string, cwd: string): PathTextEdit[] {
  if (!cwd) return [];
  const source = `${PATH_BOUNDARY}(${cwdPattern(cwd)})(?=$|[\\\\/]|[\\s"'\\x60<>()\\[\\]{},;:])`;
  const basename = pathBasename(cwd);
  return collectRegexEdits(segment, source, cwdFlags(cwd), (match) => ({
    start: match.index + match[1].length,
    end: match.index + match[0].length,
    replacement: basename,
  }));
}

function posixHomeFoldEdits(segment: string): PathTextEdit[] {
  return collectRegexEdits(segment, POSIX_HOME_FOLD_SOURCE, "g", (match) => ({
    start: match.index + match[1].length,
    end: match.index + match[0].length,
    replacement: "~",
  }));
}

function windowsHomeFoldEdits(segment: string): PathTextEdit[] {
  return collectRegexEdits(segment, WINDOWS_HOME_FOLD_SOURCE, "gi", (match) => ({
    start: match.index + match[1].length,
    end: match.index + match[0].length,
    replacement: match[3] ? "~/" : "~",
  }));
}

function sanitizeSegments(
  segments: readonly string[],
  cwd: string | null | undefined,
  mode: PathDisplayMode,
): string[] {
  if (mode === "absolute" || segments.length === 0) return [...segments];
  const normalizedCwd = cwd ? stripTrailingSeparators(cwd) : "";
  let current = [...segments];
  const runPass = (createEdits: (segment: string) => readonly PathTextEdit[]) => {
    const text = current.join("");
    if (!text) return;
    const edits = collectOutsideUrlEdits(text, createEdits);
    if (edits.length) current = applyEditsToSegments(current, edits);
  };

  if (mode === "hidden") {
    runPass((segment) => quotedHiddenEdits(segment, normalizedCwd));
    // Known cwd prefixes can contain multiple spaces, so match them before generic patterns split the path.
    if (normalizedCwd) runPass((segment) => hiddenCwdEdits(segment, normalizedCwd));
    // POSIX `~/` paths can escape spaces, while Windows `~\` paths treat the backslash as a separator.
    runPass((segment) => hiddenPatternEdits(segment, HIDDEN_POSIX_HOME_RELATIVE_SOURCE, "g"));
    runPass((segment) => hiddenPatternEdits(segment, HIDDEN_WINDOWS_HOME_RELATIVE_SOURCE, "g"));
    runPass((segment) => hiddenPatternEdits(segment, HIDDEN_POSIX_PATH_SOURCE, "g"));
    // The drive prefix already encodes case-insensitivity, so uppercase-only directory words stay case-sensitive.
    runPass((segment) => hiddenPatternEdits(segment, HIDDEN_WINDOWS_PATH_SOURCE, "g"));
    return current;
  }

  if (normalizedCwd) {
    runPass((segment) => cwdChildEdits(segment, normalizedCwd));
    runPass((segment) => cwdExactEdits(segment, normalizedCwd));
  }
  runPass(posixHomeFoldEdits);
  runPass(windowsHomeFoldEdits);
  return current;
}

export function sanitizeExportPathSegments(
  segments: readonly string[],
  cwd: string | null | undefined,
  mode: PathDisplayMode = "relative",
): string[] {
  return sanitizeSegments(segments, cwd, mode);
}

export function sanitizeExportPathText(
  text: string,
  cwd: string | null | undefined,
  mode: PathDisplayMode = "relative",
): string {
  if (!text || mode === "absolute") return text;
  return sanitizeSegments([text], cwd, mode)[0];
}
