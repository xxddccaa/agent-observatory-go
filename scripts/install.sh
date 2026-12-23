#!/bin/sh
set -eu

REPO="${AGENT_OBS_REPO:-xxddccaa/agent-observatory-go}"
INSTALL_DIR="${AGENT_OBS_INSTALL_DIR:-${HOME}/.local/bin}"
VERSION="${AGENT_OBS_VERSION:-}"
BASE_URL="${AGENT_OBS_BASE_URL:-}"
ALL_USERS="${AGENT_OBS_ALL_USERS:-0}"
PORT="${AGENT_OBS_PORT:-}"
DRY_RUN=0
APP_NAME="agent-observatory"

usage() {
  cat <<EOF
Install or upgrade ${APP_NAME} from GitHub Releases with SHA-256 verification.

Usage:
  install.sh [--version vX.Y.Z] [--install-dir DIR] [--all-users] [--port PORT] [--dry-run]

Environment variables:
  AGENT_OBS_VERSION      Version tag to install (defaults to latest release)
  AGENT_OBS_INSTALL_DIR  Destination bin directory (default: \$HOME/.local/bin)
  AGENT_OBS_ALL_USERS    Set to 1 to start/restart Linux root --all-users mode
  AGENT_OBS_PORT         Exact HTTP port (0..65535) when starting/restarting daemon
  AGENT_OBS_REPO         GitHub owner/repo (default: xxddccaa/agent-observatory-go)
  AGENT_OBS_BASE_URL     Override archive base URL (e.g. local file:// or mirror)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      [ $# -ge 2 ] || { echo "missing value for --version" >&2; exit 2; }
      VERSION="$2"
      shift 2
      ;;
    --install-dir)
      [ $# -ge 2 ] || { echo "missing value for --install-dir" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --all-users)
      ALL_USERS=1
      shift
      ;;
    --port)
      [ $# -ge 2 ] || { echo "missing value for --port" >&2; exit 2; }
      PORT="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$ALL_USERS" in
  0|1|'')
    ALL_USERS="${ALL_USERS:-0}"
    ;;
  *)
    echo "AGENT_OBS_ALL_USERS must be 0 or 1" >&2
    exit 2
    ;;
esac

if [ -n "$PORT" ]; then
  case "$PORT" in
    *[!0-9]*)
      echo "invalid --port value: ${PORT} (expected integer 0..65535)" >&2
      exit 2
      ;;
  esac
  if [ "$PORT" -gt 65535 ]; then
    echo "invalid --port value: ${PORT} (expected integer 0..65535)" >&2
    exit 2
  fi
fi

detect_os() {
  case "$(uname -s)" in
    Darwin) echo "darwin" ;;
    Linux) echo "linux" ;;
    *)
      echo "unsupported operating system: $(uname -s)" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "amd64" ;;
    arm64|aarch64) echo "arm64" ;;
    *)
      echo "unsupported CPU architecture: $(uname -m)" >&2
      exit 1
      ;;
  esac
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
  else
    echo "no SHA-256 tool found (need sha256sum, shasum, or openssl)" >&2
    exit 1
  fi
}

fetch_text() {
  curl -fsSL "$1"
}

download_file() {
  curl -fsSL --output "$2" "$1"
}

resolve_latest_version() {
  latest_url="https://github.com/${REPO}/releases/latest"
  # Prefer GitHub's web redirect over api.github.com to avoid the 60 req/hr unauthenticated IP rate limit.
  for curl_flags in "-fsSLI" "-fsSL"; do
    effective_url="$(curl $curl_flags -o /dev/null -w '%{url_effective}' "$latest_url" 2>/dev/null || true)"
    effective_url="${effective_url%/}"
    case "$effective_url" in
      */releases/tag/*)
        tag="${effective_url##*/releases/tag/}"
        tag="${tag%%\?*}"
        tag="${tag%%#*}"
        if [ -n "$tag" ]; then
          echo "$tag"
          return 0
        fi
        ;;
    esac
  done

  api_url="https://api.github.com/repos/${REPO}/releases/latest"
  tag="$(fetch_text "$api_url" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -z "$tag" ]; then
    echo "failed to resolve latest release tag from ${latest_url} or ${api_url}; pass --version explicitly" >&2
    exit 1
  fi
  echo "$tag"
}

OS="$(detect_os)"
ARCH="$(detect_arch)"

if [ "$ALL_USERS" -eq 1 ]; then
  if [ "$OS" != "linux" ] || [ "$(id -u)" -ne 0 ]; then
    echo "--all-users requires Linux running as root (effective UID 0)" >&2
    exit 2
  fi
fi

if [ -z "$VERSION" ]; then
  if [ -n "$BASE_URL" ]; then
    echo "AGENT_OBS_VERSION / --version is required when AGENT_OBS_BASE_URL is set" >&2
    exit 2
  fi
  VERSION="$(resolve_latest_version)"
fi

VERSION_NUM="${VERSION#v}"
ARCHIVE="${APP_NAME}_${VERSION_NUM}_${OS}_${ARCH}.tar.gz"

if [ -z "$BASE_URL" ]; then
  BASE_URL="https://github.com/${REPO}/releases/download/v${VERSION_NUM}"
fi
BASE_URL="${BASE_URL%/}"
ARCHIVE_URL="${BASE_URL}/${ARCHIVE}"
CHECKSUMS_URL="${BASE_URL}/checksums.txt"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "dry-run: os=${OS} arch=${ARCH} version=v${VERSION_NUM}"
  echo "dry-run: archive=${ARCHIVE_URL}"
  echo "dry-run: checksums=${CHECKSUMS_URL}"
  echo "dry-run: install_path=${INSTALL_DIR}/${APP_NAME}"
  echo "dry-run: all_users=${ALL_USERS} port=${PORT:-preserve}"
  exit 0
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM HUP

echo "Downloading ${ARCHIVE_URL}..."
download_file "$ARCHIVE_URL" "${TMP_DIR}/${ARCHIVE}"
download_file "$CHECKSUMS_URL" "${TMP_DIR}/checksums.txt"

EXPECTED_SHA="$(awk -v name="$ARCHIVE" '$2 == name { print tolower($1); exit }' "${TMP_DIR}/checksums.txt")"
if [ -z "$EXPECTED_SHA" ]; then
  echo "checksum entry missing for ${ARCHIVE} in checksums.txt" >&2
  exit 1
fi

ACTUAL_SHA="$(sha256_file "${TMP_DIR}/${ARCHIVE}")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "SHA-256 verification failed for ${ARCHIVE}: expected ${EXPECTED_SHA}, got ${ACTUAL_SHA}" >&2
  exit 1
fi

tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR"
if [ ! -f "${TMP_DIR}/${APP_NAME}" ]; then
  echo "archive did not contain expected binary ${APP_NAME}" >&2
  exit 1
fi

parse_status_port() {
  awk '/^port:[[:space:]]*[0-9]+$/ { print $2; exit }'
}

DEST_BIN="${INSTALL_DIR}/${APP_NAME}"
WAS_RUNNING_PERSONAL=0
OLD_PERSONAL_PORT=""
WAS_RUNNING_ALL_USERS=0
OLD_ALL_USERS_PORT=""

if [ -x "$DEST_BIN" ]; then
  if PERSONAL_STATUS="$("$DEST_BIN" status 2>/dev/null)"; then
    WAS_RUNNING_PERSONAL=1
    OLD_PERSONAL_PORT="$(printf '%s\n' "$PERSONAL_STATUS" | parse_status_port)"
    # Stop active daemons before swapping binaries so subsequent `aobs` calls do not reuse the stale version.
    "$DEST_BIN" stop >/dev/null 2>&1 || true
  fi
  if [ "$OS" = "linux" ] && [ "$(id -u)" -eq 0 ]; then
    if ALL_USERS_STATUS="$("$DEST_BIN" status --all-users 2>/dev/null)"; then
      WAS_RUNNING_ALL_USERS=1
      OLD_ALL_USERS_PORT="$(printf '%s\n' "$ALL_USERS_STATUS" | parse_status_port)"
      "$DEST_BIN" stop --all-users >/dev/null 2>&1 || true
    fi
  fi
fi

mkdir -p "$INSTALL_DIR"
STAGE_BIN="${INSTALL_DIR}/.${APP_NAME}.tmp.$$"
cp "${TMP_DIR}/${APP_NAME}" "$STAGE_BIN"
chmod 0755 "$STAGE_BIN"
# Stage inside destination directory so mv is an atomic same-filesystem replace.
mv -f "$STAGE_BIN" "$DEST_BIN"
ln -sf "${APP_NAME}" "${INSTALL_DIR}/aobs"

INSTALLED_VERSION="$("$DEST_BIN" --version 2>/dev/null || true)"
echo "Installed ${INSTALLED_VERSION:-${APP_NAME}} to ${DEST_BIN} (short alias: ${INSTALL_DIR}/aobs)"

if [ "$ALL_USERS" -eq 1 ] || [ "$WAS_RUNNING_ALL_USERS" -eq 1 ]; then
  START_PORT="${PORT:-$OLD_ALL_USERS_PORT}"
  if [ -n "$START_PORT" ] && [ "$START_PORT" -gt 0 ]; then
    if "$DEST_BIN" --all-users --port "$START_PORT" --no-open >/dev/null 2>&1; then
      echo "Started ${APP_NAME} --all-users daemon on port ${START_PORT}."
    else
      echo "Failed to restart --all-users daemon; run 'aobs --all-users --port ${START_PORT} --no-open'." >&2
    fi
  else
    if "$DEST_BIN" --all-users --no-open >/dev/null 2>&1; then
      echo "Started ${APP_NAME} --all-users daemon in background."
    else
      echo "Failed to restart --all-users daemon; run 'aobs --all-users --no-open'." >&2
    fi
  fi
fi

if [ "$WAS_RUNNING_PERSONAL" -eq 1 ]; then
  if [ "$ALL_USERS" -eq 0 ] && [ -n "${PORT:-}" ]; then
    if "$DEST_BIN" --port "$PORT" --no-open >/dev/null 2>&1; then
      echo "Restarted running ${APP_NAME} daemon on port ${PORT}."
    else
      echo "Stopped previous daemon; run 'aobs --port ${PORT} --no-open' to start the updated version." >&2
    fi
  elif [ "$ALL_USERS" -eq 0 ] && [ -n "$OLD_PERSONAL_PORT" ] && [ "$OLD_PERSONAL_PORT" -gt 0 ] && [ "$WAS_RUNNING_ALL_USERS" -eq 0 ]; then
    if "$DEST_BIN" --port "$OLD_PERSONAL_PORT" --no-open >/dev/null 2>&1; then
      echo "Restarted running ${APP_NAME} daemon on port ${OLD_PERSONAL_PORT}."
    else
      echo "Stopped previous daemon; run 'aobs --port ${OLD_PERSONAL_PORT} --no-open' to start the updated version." >&2
    fi
  else
    if "$DEST_BIN" --no-open >/dev/null 2>&1; then
      echo "Restarted running ${APP_NAME} daemon in background."
    else
      echo "Stopped previous daemon; run 'aobs' to start the updated version." >&2
    fi
  fi
fi

case ":${PATH:-}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo "Add ${INSTALL_DIR} to your PATH:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac
