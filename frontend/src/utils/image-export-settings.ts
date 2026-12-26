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
const PATH_SEGMENT_BODY = "[A-Za-z0-9_@+~.-]*[A-Za-z0-9_@+~-]";
const POSIX_HOME_RE = /^\/(?:Users|home)\/([^/\\]+)(\/.*)?$/;
const WINDOWS_HOME_RE = /^[A-Za-z]:[\\/]Users[\\/]([^/\\]+)([\\/].*)?$/i;
const POSIX_HOME_FOLD = /(^|[^A-Za-z0-9_.\-/\\:])(\/(?:Users|home)\/[^/\\\s"'`<>()\[\]{},;:]+)/g;
const WINDOWS_HOME_FOLD = /(^|[^A-Za-z0-9_.\-/\\:])([A-Za-z]:[\\/]Users[\\/][^/\\\s"'`<>()\[\]{},;:]+)([\\/])?/gi;
const HOME_RELATIVE_PATH = /(^|[^A-Za-z0-9_.\-/\\:])(~[\\/][^\s"'`<>()\[\]{},;:]+)/g;
const POSIX_ABSOLUTE_PATH = new RegExp(`(^|[^A-Za-z0-9_.\\-/\\\\:])((?:\\/${PATH_SEGMENT_BODY})+)`, "g");
const WINDOWS_DRIVE_PATH = /(^|[^A-Za-z0-9_])([A-Za-z]:[\\/][^\s"'`<>|?*,;:()\[\]{}]+)/g;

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
): void {
  if (!storage) return;
  try {
    storage.setItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeImageExportSettings(settings)));
  } catch {
    // Storage can be unavailable (private mode or quota); in-memory state still applies.
  }
}

const settingsState = reactive<ImageExportSettings>(readImageExportSettings());

function syncSettingsFromStorage(): void {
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
  writeImageExportSettings(next);
  return next;
}

export function resetImageExportSettings(): void {
  Object.assign(settingsState, { ...DEFAULT_IMAGE_EXPORT_SETTINGS });
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(IMAGE_EXPORT_SETTINGS_STORAGE_KEY);
  } catch {
    // Ignore storage failures; the in-memory defaults are still restored.
  }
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

function mapNonUrlSegments(text: string, transform: (segment: string) => string): string {
  const pattern = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi;
  let output = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) output += transform(text.slice(lastIndex, match.index));
    output += match[0];
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) output += transform(text.slice(lastIndex));
  return output;
}

function replaceCwdOccurrences(segment: string, cwd: string): string {
  const flags = /^[A-Za-z]:/.test(cwd) ? "gi" : "g";
  const pattern = cwdPattern(cwd);
  const boundary = "(^|[^A-Za-z0-9_.\\-/\\\\:])";
  const childPattern = new RegExp(
    `${boundary}(${pattern})[\\\\/](?=[^\\s"'\`<>()\\[\\]{},;:])`,
    flags,
  );
  const basename = pathBasename(cwd);
  const exactPattern = new RegExp(
    `${boundary}(${pattern})(?=$|[\\\\/]|[\\s"'\`<>()\\[\\]{},;:])`,
    flags,
  );
  const withChildren = segment.replace(childPattern, (_match, lead: string) => lead);
  return withChildren.replace(exactPattern, (_match, lead: string) => `${lead}${basename}`);
}

function relativizeSegment(segment: string, cwd: string): string {
  let output = cwd ? replaceCwdOccurrences(segment, cwd) : segment;
  output = output.replace(POSIX_HOME_FOLD, (_match, lead: string) => `${lead}~`);
  output = output.replace(WINDOWS_HOME_FOLD, (_match, lead: string, _home: string, separator: string | undefined) =>
    `${lead}${separator ? "~/" : "~"}`,
  );
  return output;
}

function hideCwdInSegment(segment: string, cwd: string): string {
  const flags = /^[A-Za-z]:/.test(cwd) ? "gi" : "g";
  const pattern = new RegExp(
    `(^|[^A-Za-z0-9_.\\-/\\\\:])(${cwdPattern(cwd)})(?=$|[\\\\/]|[\\s"'\`<>()\\[\\]{},;:])(?:[\\\\/][^\\s"'\`<>()\\[\\]{},;:]*)?`,
    flags,
  );
  return segment.replace(pattern, (_match, lead: string) => `${lead}${HIDDEN_PATH_LABEL}`);
}

function hidePathsInSegment(segment: string, cwd: string): string {
  let output = cwd ? hideCwdInSegment(segment, cwd) : segment;
  output = output.replace(HOME_RELATIVE_PATH, (_match, lead: string) => `${lead}${HIDDEN_PATH_LABEL}`);
  output = output.replace(POSIX_ABSOLUTE_PATH, (_match, lead: string) => `${lead}${HIDDEN_PATH_LABEL}`);
  output = output.replace(WINDOWS_DRIVE_PATH, (_match, lead: string, token: string) => {
    const trailing = /\.+$/.exec(token)?.[0] ?? "";
    return `${lead}${HIDDEN_PATH_LABEL}${trailing}`;
  });
  return output;
}

export function sanitizeExportPathText(
  text: string,
  cwd: string | null | undefined,
  mode: PathDisplayMode = "relative",
): string {
  if (!text || mode === "absolute") return text;
  const normalizedCwd = cwd ? stripTrailingSeparators(cwd) : "";
  return mapNonUrlSegments(text, (segment) =>
    mode === "hidden" ? hidePathsInSegment(segment, normalizedCwd) : relativizeSegment(segment, normalizedCwd),
  );
}
