#!/usr/bin/env bash
# scripts/ci/hostinger-deploy.sh
#
# Secure Hostinger Business Web Hosting deployment helper for ABrainoConscious.
# Supports strict target allowlisting, read-only remote preflight, dry-run diffing,
# off-webroot versioned backups, two-phase atomic deployment (assets first, then entry files),
# remote SHA-256 verification, and controlled rollback.
#
# Usage:
#   hostinger-deploy.sh preflight --target <landing|student|admin> --dist-dir <path> [--dry-run]
#   hostinger-deploy.sh deploy    --target <landing|student|admin> --dist-dir <path> --commit <sha> --run-id <id> --backup-state-file <path>
#   hostinger-deploy.sh rollback  --target <landing|student|admin> --backup-dir <remote-path>

set -euo pipefail

FORBIDDEN_DOMAIN="lightpink-capybara-371501.hostingersite.com"
BACKUP_RETENTION_COUNT=5

log() {
  printf '[hostinger-deploy] %s\n' "$*"
}

fail() {
  printf '[hostinger-deploy] ERROR: %s\n' "$*" >&2
  exit 1
}

resolve_target_config() {
  local target="$1"
  case "$target" in
    landing)
      TARGET_NAME="landing"
      ALLOWED_DOMAIN="winged-blue-lion-59.hostingersite.com"
      SITE_URL="https://winged-blue-lion-59.hostingersite.com"
      ;;
    student)
      TARGET_NAME="student"
      ALLOWED_DOMAIN="app.abrainoconscious.com"
      SITE_URL="https://app.abrainoconscious.com"
      ;;
    admin)
      TARGET_NAME="admin"
      ALLOWED_DOMAIN="admin.abrainoconscious.com"
      SITE_URL="https://admin.abrainoconscious.com"
      ;;
    *)
      fail "Invalid target '$target'. Allowed targets: landing, student, admin."
      ;;
  esac

  if [[ "$ALLOWED_DOMAIN" == "$FORBIDDEN_DOMAIN" || "$ALLOWED_DOMAIN" == *"lightpink-capybara-371501"* ]]; then
    fail "Refusing forbidden unrelated domain: $ALLOWED_DOMAIN"
  fi
}

SSH_DIR=""
cleanup_ssh() {
  if [[ -n "${SSH_DIR:-}" && -d "$SSH_DIR" ]]; then
    rm -rf "$SSH_DIR"
  fi
}

setup_ssh() {
  [[ -n "${HOSTINGER_SSH_HOST:-}" ]] || fail "HOSTINGER_SSH_HOST is empty or unset."
  [[ -n "${HOSTINGER_SSH_PORT:-}" ]] || fail "HOSTINGER_SSH_PORT is empty or unset."
  [[ -n "${HOSTINGER_SSH_USER:-}" ]] || fail "HOSTINGER_SSH_USER is empty or unset."
  [[ -n "${HOSTINGER_SSH_PRIVATE_KEY:-}" ]] || fail "HOSTINGER_SSH_PRIVATE_KEY is empty or unset."
  [[ -n "${HOSTINGER_SSH_KNOWN_HOSTS:-}" ]] || fail "HOSTINGER_SSH_KNOWN_HOSTS is empty or unset."

  if ! [[ "$HOSTINGER_SSH_PORT" =~ ^[0-9]+$ ]]; then
    fail "HOSTINGER_SSH_PORT must be numeric."
  fi

  SSH_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/hostinger-ssh-XXXXXX")"
  chmod 700 "$SSH_DIR"
  trap cleanup_ssh EXIT INT TERM

  (
    umask 077
    printf '%s\n' "$HOSTINGER_SSH_PRIVATE_KEY" > "$SSH_DIR/id_key"
    chmod 600 "$SSH_DIR/id_key"
  )

  printf '%s\n' "$HOSTINGER_SSH_KNOWN_HOSTS" > "$SSH_DIR/known_hosts"
  chmod 644 "$SSH_DIR/known_hosts"

  if [[ ! -s "$SSH_DIR/id_key" ]]; then
    fail "Temporary SSH key file is empty."
  fi
  if [[ ! -s "$SSH_DIR/known_hosts" ]]; then
    fail "Temporary known_hosts file is empty."
  fi

  SSH_OPTS=(
    -i "$SSH_DIR/id_key"
    -p "$HOSTINGER_SSH_PORT"
    -o BatchMode=yes
    -o IdentitiesOnly=yes
    -o StrictHostKeyChecking=yes
    -o "UserKnownHostsFile=$SSH_DIR/known_hosts"
    -o ConnectTimeout=15
    -o ServerAliveInterval=15
    -o ServerAliveCountMax=3
  )
  SSH_DEST="${HOSTINGER_SSH_USER}@${HOSTINGER_SSH_HOST}"
}

verify_local_dist() {
  local dist_dir="$1"
  [[ -d "$dist_dir" ]] || fail "Local dist directory does not exist: $dist_dir"

  local req_files=(".htaccess" "index.html" "version.json" "robots.txt" "site.webmanifest" "favicon.ico")
  if [[ "$TARGET_NAME" == "landing" ]]; then
    req_files+=("sitemap.xml")
  fi

  for f in "${req_files[@]}"; do
    [[ -f "$dist_dir/$f" ]] || fail "Built artifact for '$TARGET_NAME' is missing required file: $f"
  done

  [[ -d "$dist_dir/assets" ]] || fail "Built artifact for '$TARGET_NAME' is missing assets/ directory."
  [[ -d "$dist_dir/img" ]] || fail "Built artifact for '$TARGET_NAME' is missing img/ directory."

  local js_count css_count
  js_count="$(find "$dist_dir/assets" -maxdepth 2 -type f -name '*.js' | wc -l)"
  css_count="$(find "$dist_dir/assets" -maxdepth 2 -type f -name '*.css' | wc -l)"
  [[ "$js_count" -ge 1 ]] || fail "Expected at least 1 JS bundle in $dist_dir/assets."
  [[ "$css_count" -ge 1 ]] || fail "Expected at least 1 CSS bundle in $dist_dir/assets."

  # Fail closed if sensitive or forbidden artifacts somehow exist in dist
  local bad_files
  bad_files="$(find "$dist_dir" \( -name '.env*' -o -name '*.map' -o -name '*.pem' -o -name '*.key' -o -name 'node_modules' \) -print)"
  if [[ -n "$bad_files" ]]; then
    fail "Forbidden files detected in artifact directory: $bad_files"
  fi
}

run_remote_preflight() {
  log "Running read-only Hostinger preflight for target='$TARGET_NAME' ($ALLOWED_DOMAIN)..."

  local preflight_out
  preflight_out="$(ssh "${SSH_OPTS[@]}" "$SSH_DEST" bash -s -- "$HOSTINGER_SSH_USER" "$ALLOWED_DOMAIN" "$FORBIDDEN_DOMAIN" <<'REMOTE_PREFLIGHT'
set -euo pipefail
EXPECTED_USER="$1"
DOMAIN="$2"
FORBIDDEN="$3"

ACTUAL_USER="$(id -un)"
if [[ "$ACTUAL_USER" != "$EXPECTED_USER" ]]; then
  echo "Remote user mismatch: expected $EXPECTED_USER, got $ACTUAL_USER" >&2
  exit 2
fi

HOME_REAL="$(cd "$HOME" && pwd -P)"
if [[ -z "$HOME_REAL" || "$HOME_REAL" == "/" ]]; then
  echo "Refusing invalid remote HOME path: '$HOME_REAL'" >&2
  exit 3
fi

TARGET_REL="$HOME_REAL/domains/$DOMAIN/public_html"
if [[ "$TARGET_REL" == *"$FORBIDDEN"* ]]; then
  echo "Refusing forbidden WordPress directory." >&2
  exit 4
fi

if [[ ! -d "$TARGET_REL" ]]; then
  echo "Target document root does not exist: $TARGET_REL (will not auto-create)" >&2
  exit 5
fi

TARGET_REAL="$(cd "$TARGET_REL" && pwd -P)"
EXPECTED_CANONICAL="$HOME_REAL/domains/$DOMAIN/public_html"
if [[ -z "$TARGET_REAL" || "$TARGET_REAL" == "$HOME_REAL" || "$TARGET_REAL" == "$HOME_REAL/domains" || "$TARGET_REAL" == "$HOME_REAL/domains/$DOMAIN" || "$TARGET_REAL" != "$EXPECTED_CANONICAL" ]]; then
  echo "Canonical target path verification failed: resolved '$TARGET_REAL', expected '$EXPECTED_CANONICAL'" >&2
  exit 6
fi

if [[ ! -w "$TARGET_REAL" ]]; then
  echo "Target directory is not writable: $TARGET_REAL" >&2
  exit 7
fi

AVAIL_MB="$(df -Pm "$TARGET_REAL" | awk 'NR==2 {print $4}')"
if ! [[ "$AVAIL_MB" =~ ^[0-9]+$ ]] || [[ "$AVAIL_MB" -lt 50 ]]; then
  echo "Insufficient remote disk space at $TARGET_REAL: ${AVAIL_MB:-unknown} MB" >&2
  exit 8
fi

for cmd in tar cp mv rm mkdir find mktemp ls awk; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required remote command: $cmd" >&2
    exit 9
  fi
done

HAS_RSYNC=0
if command -v rsync >/dev/null 2>&1; then
  HAS_RSYNC=1
fi

SHA_TOOL=""
if command -v sha256sum >/dev/null 2>&1; then
  SHA_TOOL="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  SHA_TOOL="shasum -a 256"
else
  echo "Missing remote SHA-256 verification tool (sha256sum or shasum)" >&2
  exit 10
fi

PREV_COMMIT="none"
if [[ -f "$TARGET_REAL/version.json" ]]; then
  PREV_COMMIT="$(tr -d '\r\n' < "$TARGET_REAL/version.json" | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  PREV_COMMIT="${PREV_COMMIT:-unknown}"
fi

HAS_WELL_KNOWN=0
if [[ -d "$TARGET_REAL/.well-known" ]]; then
  HAS_WELL_KNOWN=1
fi

printf 'PREFLIGHT_HOME=%s\n' "$HOME_REAL"
printf 'PREFLIGHT_TARGET=%s\n' "$TARGET_REAL"
printf 'PREFLIGHT_AVAIL_MB=%s\n' "$AVAIL_MB"
printf 'PREFLIGHT_HAS_RSYNC=%s\n' "$HAS_RSYNC"
printf 'PREFLIGHT_SHA_TOOL=%s\n' "$SHA_TOOL"
printf 'PREFLIGHT_PREV_COMMIT=%s\n' "$PREV_COMMIT"
printf 'PREFLIGHT_HAS_WELL_KNOWN=%s\n' "$HAS_WELL_KNOWN"
REMOTE_PREFLIGHT
)"

  REMOTE_HOME="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_HOME=//p')"
  REMOTE_TARGET="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_TARGET=//p')"
  REMOTE_AVAIL_MB="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_AVAIL_MB=//p')"
  REMOTE_HAS_RSYNC="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_HAS_RSYNC=//p')"
  REMOTE_SHA_TOOL="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_SHA_TOOL=//p')"
  REMOTE_PREV_COMMIT="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_PREV_COMMIT=//p')"
  REMOTE_HAS_WELL_KNOWN="$(printf '%s\n' "$preflight_out" | sed -n 's/^PREFLIGHT_HAS_WELL_KNOWN=//p')"

  [[ -n "$REMOTE_TARGET" ]] || fail "Preflight did not return resolved remote target path."
  log "Preflight PASSED: target=$REMOTE_TARGET, avail=${REMOTE_AVAIL_MB}MB, rsync=$REMOTE_HAS_RSYNC, prevCommit=$REMOTE_PREV_COMMIT, wellKnown=$REMOTE_HAS_WELL_KNOWN"
}

run_dry_run_report() {
  local dist_dir="$1"
  local file_count
  file_count="$(find "$dist_dir" -type f | wc -l)"
  local incoming_commit
  incoming_commit="$(tr -d '\r\n' < "$dist_dir/version.json" | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"

  log "DRY RUN ACTIVE: No remote files will be created, modified, or deleted."
  log "Local artifact files ready: $file_count (commit=${incoming_commit:-unknown})"

  local dry_preview=""
  if [[ "$REMOTE_HAS_RSYNC" == "1" ]]; then
    dry_preview="$(rsync -rlpt --dry-run --itemize-changes --omit-dir-times \
      --exclude='.well-known/' \
      -e "ssh ${SSH_OPTS[*]}" \
      "$dist_dir/" "${SSH_DEST}:${REMOTE_TARGET}/" | head -n 60 || true)"
  else
    dry_preview="rsync unavailable on remote; live deploy uses compressed tar-over-SSH staging + atomic mv cutover."
  fi

  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    {
      echo "### Hostinger Deployment Dry Run (\`$TARGET_NAME\`)"
      echo "- **Site URL:** $SITE_URL"
      echo "- **Remote Target:** \`$REMOTE_TARGET\`"
      echo "- **Available Disk Space:** ${REMOTE_AVAIL_MB} MB"
      echo "- **Remote \`rsync\` Available:** \`$REMOTE_HAS_RSYNC\`"
      echo "- **Current Live Commit:** \`$REMOTE_PREV_COMMIT\`"
      echo "- **Incoming Build Commit:** \`${incoming_commit:-unknown}\`"
      echo "- **Verified Local Files:** $file_count (includes \`.htaccess\`, \`index.html\`, \`version.json\`)"
      echo "- **Remote Mutations Performed:** None (\`dry_run=true\`)"
      if [[ -n "$dry_preview" ]]; then
        echo ""
        echo "<details><summary>Transfer Plan Preview (first 60 entries)</summary>"
        echo ""
        echo '```text'
        echo "$dry_preview"
        echo '```'
        echo "</details>"
      fi
    } >> "$GITHUB_STEP_SUMMARY"
  fi
}

create_remote_backup() {
  local incoming_commit="$1"
  local run_id="$2"
  local timestamp
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"

  local safe_prev="${REMOTE_PREV_COMMIT//[^a-zA-Z0-9_-]/_}"
  safe_prev="${safe_prev:-unknown}"
  BACKUP_DIR="${REMOTE_HOME}/deploy-backups/${TARGET_NAME}/${timestamp}_${safe_prev}"

  log "Creating off-webroot backup at $BACKUP_DIR..."
  ssh "${SSH_OPTS[@]}" "$SSH_DEST" bash -s -- \
    "$REMOTE_HOME" "$REMOTE_TARGET" "$BACKUP_DIR" "$TARGET_NAME" "$ALLOWED_DOMAIN" "$timestamp" "$safe_prev" "$incoming_commit" "$run_id" <<'REMOTE_BACKUP'
set -euo pipefail
HOME_REAL="$1"
TARGET_REAL="$2"
BACKUP_DIR="$3"
TARGET_NAME="$4"
DOMAIN="$5"
TS="$6"
PREV_COMMIT="$7"
INCOMING_COMMIT="$8"
RUN_ID="$9"

case "$BACKUP_DIR" in
  "$HOME_REAL/deploy-backups/$TARGET_NAME/"*) ;;
  *) echo "Refusing unexpected backup path: $BACKUP_DIR" >&2; exit 11 ;;
esac

mkdir -p "$BACKUP_DIR/snapshot"
cp -a "$TARGET_REAL/." "$BACKUP_DIR/snapshot/"

if [[ -f "$TARGET_REAL/index.html" && ! -f "$BACKUP_DIR/snapshot/index.html" ]]; then
  echo "Backup verification failed: snapshot/index.html missing" >&2
  exit 12
fi
if [[ -f "$TARGET_REAL/.htaccess" && ! -f "$BACKUP_DIR/snapshot/.htaccess" ]]; then
  echo "Backup verification failed: snapshot/.htaccess missing" >&2
  exit 13
fi

cat > "$BACKUP_DIR/backup-meta.json" <<EOF
{
  "target": "$TARGET_NAME",
  "domain": "$DOMAIN",
  "targetPath": "$TARGET_REAL",
  "timestampUtc": "$TS",
  "previousCommit": "$PREV_COMMIT",
  "incomingCommit": "$INCOMING_COMMIT",
  "githubRunId": "$RUN_ID"
}
EOF
test -s "$BACKUP_DIR/backup-meta.json"
REMOTE_BACKUP

  log "Backup verified cleanly: $BACKUP_DIR"
}

perform_live_deploy() {
  local dist_dir="$1"
  local incoming_commit="$2"
  local run_id="$3"
  local backup_state_file="${4:-}"

  create_remote_backup "$incoming_commit" "$run_id"
  if [[ -n "$backup_state_file" ]]; then
    printf '%s\n' "$BACKUP_DIR" > "$backup_state_file"
  fi

  local stage_dir="${REMOTE_HOME}/deploy-staging/${TARGET_NAME}_${run_id}_$$"
  log "Uploading verified artifact to remote staging: $stage_dir"

  ssh "${SSH_OPTS[@]}" "$SSH_DEST" "mkdir -p '$stage_dir'"
  if [[ "$REMOTE_HAS_RSYNC" == "1" ]]; then
    rsync -rlptz --checksum --omit-dir-times -e "ssh ${SSH_OPTS[*]}" "$dist_dir/" "${SSH_DEST}:${stage_dir}/"
  else
    tar -C "$dist_dir" -czf - . | ssh "${SSH_OPTS[@]}" "$SSH_DEST" "tar -xzf - -C '$stage_dir'"
  fi

  local expected_index_sha expected_htaccess_sha expected_version_sha
  expected_index_sha="$(sha256sum "$dist_dir/index.html" | awk '{print $1}')"
  expected_htaccess_sha="$(sha256sum "$dist_dir/.htaccess" | awk '{print $1}')"
  expected_version_sha="$(sha256sum "$dist_dir/version.json" | awk '{print $1}')"

  log "Executing Phase 1 (assets first) + Phase 2 (atomic entry cutover)..."
  ssh "${SSH_OPTS[@]}" "$SSH_DEST" bash -s -- \
    "$REMOTE_HOME" "$REMOTE_TARGET" "$stage_dir" "$TARGET_NAME" \
    "$expected_index_sha" "$expected_htaccess_sha" "$expected_version_sha" <<'REMOTE_CUTOVER'
set -euo pipefail
HOME_REAL="$1"
TARGET_REAL="$2"
STAGE_DIR="$3"
TARGET_NAME="$4"
EXP_INDEX_SHA="$5"
EXP_HTACCESS_SHA="$6"
EXP_VERSION_SHA="$7"

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

cleanup_stage() {
  rm -rf "$STAGE_DIR"
}
trap cleanup_stage EXIT

# Verify staging received critical files cleanly before touching public_html
[[ "$(hash_file "$STAGE_DIR/index.html")" == "$EXP_INDEX_SHA" ]] || { echo "Stage checksum mismatch for index.html" >&2; exit 21; }
[[ "$(hash_file "$STAGE_DIR/.htaccess")" == "$EXP_HTACCESS_SHA" ]] || { echo "Stage checksum mismatch for .htaccess" >&2; exit 22; }
[[ "$(hash_file "$STAGE_DIR/version.json")" == "$EXP_VERSION_SHA" ]] || { echo "Stage checksum mismatch for version.json" >&2; exit 23; }

# Phase 1: Copy hashed assets, images, icons, and auxiliary non-entry files FIRST
# Old hashed assets in assets/ are preserved for active sessions (prune only >7 days old)
for subdir in assets img; do
  if [[ -d "$STAGE_DIR/$subdir" ]]; then
    mkdir -p "$TARGET_REAL/$subdir"
    cp -a "$STAGE_DIR/$subdir/." "$TARGET_REAL/$subdir/"
  fi
done

for entry in "$STAGE_DIR"/*; do
  base="$(basename "$entry")"
  case "$base" in
    assets|img|index.html|.htaccess|version.json|robots.txt|sitemap.xml|site.webmanifest|manifest.webmanifest|.well-known)
      continue
      ;;
  esac
  if [[ -d "$entry" ]]; then
    mkdir -p "$TARGET_REAL/$base"
    cp -a "$entry/." "$TARGET_REAL/$base/"
  elif [[ -f "$entry" ]]; then
    cp -a "$entry" "$TARGET_REAL/.tmp.${base}.$$"
    mv -f "$TARGET_REAL/.tmp.${base}.$$" "$TARGET_REAL/$base"
  fi
done

# Phase 2: Replace critical entry files safely using staging temp files + atomic rename
# index.html is swapped LAST so visitors never read new HTML pointing to unuploaded assets
for f in site.webmanifest manifest.webmanifest robots.txt sitemap.xml .htaccess version.json index.html; do
  if [[ -f "$STAGE_DIR/$f" ]]; then
    cp -a "$STAGE_DIR/$f" "$TARGET_REAL/.tmp.${f}.$$"
    mv -f "$TARGET_REAL/.tmp.${f}.$$" "$TARGET_REAL/$f"
  fi
done

# Prune only aged hashed bundles older than 7 days inside assets/
if [[ -d "$TARGET_REAL/assets" ]]; then
  find "$TARGET_REAL/assets" -type f -mtime +7 -delete || true
fi

# Verify final live entry file checksums
[[ "$(hash_file "$TARGET_REAL/index.html")" == "$EXP_INDEX_SHA" ]] || { echo "Live checksum mismatch for index.html" >&2; exit 24; }
[[ "$(hash_file "$TARGET_REAL/.htaccess")" == "$EXP_HTACCESS_SHA" ]] || { echo "Live checksum mismatch for .htaccess" >&2; exit 25; }
[[ "$(hash_file "$TARGET_REAL/version.json")" == "$EXP_VERSION_SHA" ]] || { echo "Live checksum mismatch for version.json" >&2; exit 26; }
REMOTE_CUTOVER

  log "Live deployment transferred and checksum-verified for $TARGET_NAME ($SITE_URL)."
}

prune_old_backups() {
  ssh "${SSH_OPTS[@]}" "$SSH_DEST" bash -s -- "$REMOTE_HOME" "$TARGET_NAME" "$BACKUP_RETENTION_COUNT" <<'REMOTE_PRUNE'
set -euo pipefail
HOME_REAL="$1"
TARGET_NAME="$2"
KEEP="$3"
BACKUP_BASE="$HOME_REAL/deploy-backups/$TARGET_NAME"

if [[ -d "$BACKUP_BASE" ]]; then
  mapfile -t dirs < <(ls -1dt "$BACKUP_BASE"/*/ 2>/dev/null || true)
  if (( ${#dirs[@]} > KEEP )); then
    for old_dir in "${dirs[@]:KEEP}"; do
      case "$old_dir" in
        "$BACKUP_BASE/"*) rm -rf "$old_dir" ;;
      esac
    done
  fi
fi
REMOTE_PRUNE
  log "Retained up to $BACKUP_RETENTION_COUNT backups for $TARGET_NAME."
}

perform_rollback() {
  local backup_dir="$1"
  [[ -n "$backup_dir" ]] || fail "Missing --backup-dir for rollback."
  log "ROLLBACK: Restoring $TARGET_NAME from backup '$backup_dir'..."

  ssh "${SSH_OPTS[@]}" "$SSH_DEST" bash -s -- "$REMOTE_HOME" "$REMOTE_TARGET" "$TARGET_NAME" "$backup_dir" <<'REMOTE_ROLLBACK'
set -euo pipefail
HOME_REAL="$1"
TARGET_REAL="$2"
TARGET_NAME="$3"
BACKUP_DIR="$4"

case "$BACKUP_DIR" in
  "$HOME_REAL/deploy-backups/$TARGET_NAME/"*) ;;
  *) echo "Refusing unexpected rollback backup directory: $BACKUP_DIR" >&2; exit 31 ;;
esac

SNAP="$BACKUP_DIR/snapshot"
[[ -d "$SNAP" ]] || { echo "Snapshot directory missing: $SNAP" >&2; exit 32; }

for subdir in assets img; do
  if [[ -d "$SNAP/$subdir" ]]; then
    mkdir -p "$TARGET_REAL/$subdir"
    cp -a "$SNAP/$subdir/." "$TARGET_REAL/$subdir/"
  fi
done

for entry in "$SNAP"/*; do
  base="$(basename "$entry")"
  case "$base" in
    assets|img|index.html|.htaccess|version.json|robots.txt|sitemap.xml|site.webmanifest|manifest.webmanifest|.well-known)
      continue
      ;;
  esac
  if [[ -d "$entry" ]]; then
    mkdir -p "$TARGET_REAL/$base"
    cp -a "$entry/." "$TARGET_REAL/$base/"
  elif [[ -f "$entry" ]]; then
    cp -a "$entry" "$TARGET_REAL/.tmp.${base}.$$"
    mv -f "$TARGET_REAL/.tmp.${base}.$$" "$TARGET_REAL/$base"
  fi
done

for f in site.webmanifest manifest.webmanifest robots.txt sitemap.xml .htaccess version.json index.html; do
  if [[ -f "$SNAP/$f" ]]; then
    cp -a "$SNAP/$f" "$TARGET_REAL/.tmp.rb.${f}.$$"
    mv -f "$TARGET_REAL/.tmp.rb.${f}.$$" "$TARGET_REAL/$f"
  elif [[ "$f" == "version.json" && -f "$TARGET_REAL/version.json" ]]; then
    rm -f "$TARGET_REAL/version.json"
  fi
done

if [[ -f "$SNAP/index.html" ]]; then
  cmp -s "$SNAP/index.html" "$TARGET_REAL/index.html" || { echo "Rollback verify failed for index.html" >&2; exit 33; }
fi
if [[ -f "$SNAP/.htaccess" ]]; then
  cmp -s "$SNAP/.htaccess" "$TARGET_REAL/.htaccess" || { echo "Rollback verify failed for .htaccess" >&2; exit 34; }
fi
REMOTE_ROLLBACK

  log "ROLLBACK SUCCEEDED for $TARGET_NAME from '$backup_dir'."
}

ACTION="${1:-}"
[[ -n "$ACTION" ]] || fail "Missing subcommand (preflight | deploy | rollback | prune-backups)."
shift

TARGET=""
DIST_DIR=""
DRY_RUN="false"
COMMIT_SHA="unknown"
RUN_ID="manual"
BACKUP_DIR_ARG=""
BACKUP_STATE_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="${2:-}"; shift 2 ;;
    --dist-dir) DIST_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    --commit) COMMIT_SHA="${2:-unknown}"; shift 2 ;;
    --run-id) RUN_ID="${2:-manual}"; shift 2 ;;
    --backup-dir) BACKUP_DIR_ARG="${2:-}"; shift 2 ;;
    --backup-state-file) BACKUP_STATE_FILE="${2:-}"; shift 2 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done

resolve_target_config "$TARGET"

case "$ACTION" in
  preflight)
    verify_local_dist "$DIST_DIR"
    setup_ssh
    run_remote_preflight
    if [[ "$DRY_RUN" == "true" ]]; then
      run_dry_run_report "$DIST_DIR"
    fi
    ;;
  deploy)
    verify_local_dist "$DIST_DIR"
    setup_ssh
    run_remote_preflight
    perform_live_deploy "$DIST_DIR" "$COMMIT_SHA" "$RUN_ID" "$BACKUP_STATE_FILE"
    ;;
  prune-backups)
    setup_ssh
    run_remote_preflight
    prune_old_backups
    ;;
  rollback)
    setup_ssh
    run_remote_preflight
    perform_rollback "$BACKUP_DIR_ARG"
    ;;
  *)
    fail "Unknown subcommand: $ACTION"
    ;;
esac
