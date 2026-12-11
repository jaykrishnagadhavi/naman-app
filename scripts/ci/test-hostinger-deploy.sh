#!/usr/bin/env sh
# Regression test suite for Hostinger remote backup pruning in restricted POSIX shells
# without /dev/fd, process substitution, mapfile, or herestrings.
set -eu

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)"
REPO_ROOT="$(CDPATH='' cd -- "$SCRIPT_DIR/../.." && pwd -P)"
HOSTINGER_SCRIPT="$REPO_ROOT/scripts/ci/hostinger-deploy.sh"
LOCAL_INFRA_SCRIPT="$REPO_ROOT/scripts/ci/local-infra.sh"

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/hostinger-prune-test.XXXXXX")"
cleanup() {
  chmod -R u+rwx "$TMP_ROOT" 2>/dev/null || true
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT INT TERM

PRUNE_SCRIPT="$TMP_ROOT/remote_prune.sh"
VERIFY_SEO_SCRIPT="$TMP_ROOT/remote_verify_seo.sh"

# Extract the exact REMOTE_PRUNE and REMOTE_VERIFY_SEO heredocs verbatim (stripping CR if checked out on Windows).
awk '
  /<<'\''REMOTE_PRUNE'\''$/ { in_block=1; next }
  /^REMOTE_PRUNE$/ { in_block=0; exit }
  in_block { gsub(/\r$/, ""); print }
' "$HOSTINGER_SCRIPT" > "$PRUNE_SCRIPT"

awk '
  /<<'\''REMOTE_VERIFY_SEO'\''$/ { in_block=1; next }
  /^REMOTE_VERIFY_SEO$/ { in_block=0; exit }
  in_block { gsub(/\r$/, ""); print }
' "$HOSTINGER_SCRIPT" > "$VERIFY_SEO_SCRIPT"

if [ ! -s "$PRUNE_SCRIPT" ] || [ ! -s "$VERIFY_SEO_SCRIPT" ]; then
  printf 'FAIL: Could not extract REMOTE_PRUNE or REMOTE_VERIFY_SEO from %s\n' "$HOSTINGER_SCRIPT" >&2
  exit 1
fi

# 1. Static checks across shell scripts: forbid /dev/fd dependencies.
for checked_file in "$PRUNE_SCRIPT" "$VERIFY_SEO_SCRIPT" "$HOSTINGER_SCRIPT" "$LOCAL_INFRA_SCRIPT"; do
  if grep -nE '<\(|>\(|/dev/fd|\bmapfile\b|\breadarray\b|<<<' "$checked_file" >/dev/null 2>&1; then
    printf 'FAIL: Disallowed process substitution, herestring, mapfile, or /dev/fd found in %s:\n' "$checked_file" >&2
    grep -nE '<\(|>\(|/dev/fd|\bmapfile\b|\breadarray\b|<<<' "$checked_file" >&2 || true
    exit 1
  fi
done

# 2. Syntax validation in both sh and bash (if installed).
sh -n "$PRUNE_SCRIPT"
sh -n "$VERIFY_SEO_SCRIPT"
if command -v bash >/dev/null 2>&1; then
  bash -n "$PRUNE_SCRIPT"
  bash -n "$VERIFY_SEO_SCRIPT"
  bash -n "$HOSTINGER_SCRIPT"
  bash -n "$LOCAL_INFRA_SCRIPT"
fi

# Verify POSIX chmod enforcement capability in current runtime (e.g. skipped under root or Windows NTFS).
SYMLINK_CHECK_STATUS="skipped (OS did not create native POSIX symlink)"
OS_NAME="$(uname -s 2>/dev/null || printf 'unknown')"
POSIX_CHMOD_ENFORCED="no"
if [ "$(id -u)" -ne 0 ]; then
  perm_probe="$TMP_ROOT/perm-probe"
  mkdir -p "$perm_probe/child"
  chmod 0555 "$perm_probe"
  if ! rmdir "$perm_probe/child" 2>/dev/null; then
    POSIX_CHMOD_ENFORCED="yes"
  fi
  chmod 0755 "$perm_probe" 2>/dev/null || true
  rm -rf "$perm_probe"
fi

run_case_suite_with_shell() {
  SHELL_BIN="$1"
  printf 'Running REMOTE_PRUNE regression tests under %s...\n' "$SHELL_BIN"

  # Case A: Missing backup directory exits 0 and preserves live domains.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-missing"
  mkdir -p "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html"
  printf 'live-ok\n' > "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html/index.html"
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" >/dev/null
  [ -f "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html/index.html" ]

  # Case B: Empty backup directory exits 0 safely.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-empty"
  mkdir -p "$CASE_HOME/deploy-backups/landing"
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" >/dev/null
  [ -d "$CASE_HOME/deploy-backups/landing" ]

  # Case C: <= 5 backups keeps all 5.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-five"
  mkdir -p "$CASE_HOME/deploy-backups/admin"
  for i in 1 2 3 4 5; do
    d="$CASE_HOME/deploy-backups/admin/20261201T00000${i}Z-b${i}"
    mkdir -p "$d"
    printf 'v%s\n' "$i" > "$d/index.html"
    touch -t "20261201000${i}.00" "$d"
  done
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "admin" "5" "" >/dev/null
  for i in 1 2 3 4 5; do
    [ -d "$CASE_HOME/deploy-backups/admin/20261201T00000${i}Z-b${i}" ]
  done

  # Case D: 8 staggered backups retain newest 5 (b4..b8) and remove oldest 3 (b1..b3),
  # while keeping domains/ and other targets untouched.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-eight"
  mkdir -p "$CASE_HOME/deploy-backups/landing" \
           "$CASE_HOME/deploy-backups/student/20250101T000000Z-other-target" \
           "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html"
  printf 'live-site\n' > "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html/index.html"
  printf 'other-backup\n' > "$CASE_HOME/deploy-backups/student/20250101T000000Z-other-target/index.html"
  for i in 1 2 3 4 5 6 7 8; do
    d="$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-b${i}"
    mkdir -p "$d"
    printf 'v%s\n' "$i" > "$d/index.html"
    touch -t "20261201000${i}.00" "$d"
  done
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" >/dev/null
  for i in 1 2 3; do
    if [ -e "$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-b${i}" ]; then
      printf 'FAIL (%s): expected old backup b%s to be pruned\n' "$SHELL_BIN" "$i" >&2
      exit 1
    fi
  done
  for i in 4 5 6 7 8; do
    if [ ! -d "$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-b${i}" ]; then
      printf 'FAIL (%s): expected recent backup b%s to be retained\n' "$SHELL_BIN" "$i" >&2
      exit 1
    fi
  done
  [ -f "$CASE_HOME/domains/winged-blue-lion-59.hostingersite.com/public_html/index.html" ]
  [ -f "$CASE_HOME/deploy-backups/student/20250101T000000Z-other-target/index.html" ]

  # Case E: Equal timestamps still retain newest-named 5 deterministically.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-ties"
  mkdir -p "$CASE_HOME/deploy-backups/student"
  for name in a b c d e f g; do
    d="$CASE_HOME/deploy-backups/student/20261201T000000Z-${name}"
    mkdir -p "$d"
    printf '%s\n' "$name" > "$d/index.html"
    touch -t "202612010100.00" "$d"
  done
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "student" "5" "" >/dev/null
  for name in a b; do
    [ ! -e "$CASE_HOME/deploy-backups/student/20261201T000000Z-${name}" ]
  done
  for name in c d e f g; do
    [ -d "$CASE_HOME/deploy-backups/student/20261201T000000Z-${name}" ]
  done

  # Case F: Protected rollback backup (--backup-dir) is never deleted even if oldest mtime.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-protected"
  mkdir -p "$CASE_HOME/deploy-backups/landing"
  PROTECTED_DIR="$CASE_HOME/deploy-backups/landing/20261201T000001Z-current-rollback"
  mkdir -p "$PROTECTED_DIR"
  printf 'rollback\n' > "$PROTECTED_DIR/index.html"
  touch -t "202612010001.00" "$PROTECTED_DIR"
  for i in 2 3 4 5 6 7; do
    d="$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-newer"
    mkdir -p "$d"
    printf '%s\n' "$i" > "$d/index.html"
    touch -t "20261201000${i}.00" "$d"
  done
  "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "$PROTECTED_DIR" >/dev/null
  [ -d "$PROTECTED_DIR" ]
  [ ! -e "$CASE_HOME/deploy-backups/landing/20261201T000002Z-newer" ]
  for i in 3 4 5 6 7; do
    [ -d "$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-newer" ]
  done

  # Case G: Symbolic link inside backup directory is skipped without deleting its target
  # and without counting against the 5-backup retention budget (when OS supports symlinks).
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-symlink-entry"
  OUTSIDE_TARGET="$TMP_ROOT/${SHELL_BIN}-outside-target"
  mkdir -p "$CASE_HOME/deploy-backups/landing" "$OUTSIDE_TARGET"
  printf 'do-not-delete\n' > "$OUTSIDE_TARGET/precious.txt"
  LINK_PATH="$CASE_HOME/deploy-backups/landing/99999999T999999Z-evil-symlink"
  if ln -s "$OUTSIDE_TARGET" "$LINK_PATH" 2>/dev/null && [ -L "$LINK_PATH" ]; then
    SYMLINK_CHECK_STATUS="ran"
    for i in 1 2 3 4 5 6; do
      d="$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-real"
      mkdir -p "$d"
      touch -t "20261201000${i}.00" "$d"
    done
    "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" 2>/dev/null
    [ -f "$OUTSIDE_TARGET/precious.txt" ]
    [ ! -e "$CASE_HOME/deploy-backups/landing/20261201T000001Z-real" ]
    for i in 2 3 4 5 6; do
      [ -d "$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-real" ]
    done
  elif [ "$OS_NAME" = "Linux" ]; then
    printf 'FAIL (%s): expected native symlink creation to succeed on Linux\n' "$SHELL_BIN" >&2
    exit 1
  fi

  # Case H: Symlinked backup root is rejected non-zero without touching target.
  CASE_HOME="$TMP_ROOT/${SHELL_BIN}-symlink-root"
  mkdir -p "$CASE_HOME/deploy-backups"
  ROOT_LINK="$CASE_HOME/deploy-backups/landing"
  if ln -s "$OUTSIDE_TARGET" "$ROOT_LINK" 2>/dev/null && [ -L "$ROOT_LINK" ]; then
    if "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" 2>/dev/null; then
      printf 'FAIL (%s): symlinked backup root should have exited non-zero\n' "$SHELL_BIN" >&2
      exit 1
    fi
    [ -f "$OUTSIDE_TARGET/precious.txt" ]
  elif [ "$OS_NAME" = "Linux" ]; then
    printf 'FAIL (%s): expected native root symlink creation to succeed on Linux\n' "$SHELL_BIN" >&2
    exit 1
  fi

  # Case I: Invalid / traversal targets rejected non-zero.
  for bad_target in "domains" "../domains" "wordpress" ""; do
    if "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "$bad_target" "5" "" 2>/dev/null; then
      printf 'FAIL (%s): disallowed target "%s" should have failed\n' "$SHELL_BIN" "$bad_target" >&2
      exit 1
    fi
  done

  # Case J: Permission failure exits non-zero when POSIX permissions are enforced.
  if [ "$POSIX_CHMOD_ENFORCED" = "yes" ]; then
    CASE_HOME="$TMP_ROOT/${SHELL_BIN}-perm-ro"
    mkdir -p "$CASE_HOME/deploy-backups/landing"
    for i in 1 2 3 4 5 6; do
      d="$CASE_HOME/deploy-backups/landing/20261201T00000${i}Z-p"
      mkdir -p "$d"
      touch -t "20261201000${i}.00" "$d"
    done
    chmod 0555 "$CASE_HOME/deploy-backups/landing"
    if "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" 2>/dev/null; then
      chmod 0755 "$CASE_HOME/deploy-backups/landing"
      printf 'FAIL (%s): read-only backup dir with >5 entries should fail prune\n' "$SHELL_BIN" >&2
      exit 1
    fi
    chmod 0755 "$CASE_HOME/deploy-backups/landing"

    chmod 0000 "$CASE_HOME/deploy-backups/landing"
    if "$SHELL_BIN" "$PRUNE_SCRIPT" "$CASE_HOME" "landing" "5" "" 2>/dev/null; then
      chmod 0755 "$CASE_HOME/deploy-backups/landing"
      printf 'FAIL (%s): chmod 0000 backup dir should fail prune\n' "$SHELL_BIN" >&2
      exit 1
    fi
    chmod 0755 "$CASE_HOME/deploy-backups/landing"
  fi

  # Case K: REMOTE_VERIFY_SEO validates robots.txt & sitemap.xml SHA-256 and rejects mismatches
  SEO_DOCROOT="$TMP_ROOT/${SHELL_BIN}-seo-docroot"
  mkdir -p "$SEO_DOCROOT"
  printf 'User-agent: *\nAllow: /\nSitemap: https://abrainoconscious.com/sitemap.xml\n' > "$SEO_DOCROOT/robots.txt"
  printf '<urlset></urlset>\n' > "$SEO_DOCROOT/sitemap.xml"
  if command -v sha256sum >/dev/null 2>&1; then
    R_SHA="$(sha256sum "$SEO_DOCROOT/robots.txt" | awk '{print $1}')"
    S_SHA="$(sha256sum "$SEO_DOCROOT/sitemap.xml" | awk '{print $1}')"
  else
    R_SHA="$(shasum -a 256 "$SEO_DOCROOT/robots.txt" | awk '{print $1}')"
    S_SHA="$(shasum -a 256 "$SEO_DOCROOT/sitemap.xml" | awk '{print $1}')"
  fi
  SEO_OUT="$("$SHELL_BIN" "$VERIFY_SEO_SCRIPT" "$SEO_DOCROOT" "landing" "$R_SHA" "$S_SHA")"
  printf '%s\n' "$SEO_OUT" | grep -q "ORIGIN_ROBOTS_SHA256=$R_SHA"
  if "$SHELL_BIN" "$VERIFY_SEO_SCRIPT" "$SEO_DOCROOT" "landing" "0000000000000000000000000000000000000000000000000000000000000000" "$S_SHA" 2>/dev/null; then
    printf 'FAIL (%s): expected REMOTE_VERIFY_SEO to reject mismatched robots.txt SHA-256\n' "$SHELL_BIN" >&2
    exit 1
  fi
}

run_case_suite_with_shell sh
if command -v bash >/dev/null 2>&1; then
  run_case_suite_with_shell bash
fi

printf 'PASS: Hostinger backup pruning regression tests passed (symlink checks: %s; chmod checks: %s).\n' \
  "$SYMLINK_CHECK_STATUS" "$POSIX_CHMOD_ENFORCED"
