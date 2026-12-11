#!/usr/bin/env bash
# scripts/ci/local-infra.sh
#
# Shared local CI infrastructure helper for GitHub Actions and local integration runs.
# Handles Docker & Supabase CLI checks, isolated local Supabase startup & readiness,
# Docker Compose Caddy/tusd/video-api/worker/redis startup wired strictly to local Supabase,
# safe non-secret failure diagnostics, and guaranteed cleanup.
#
# Subcommands:
#   local-infra.sh start-supabase
#   local-infra.sh start-video-stack
#   local-infra.sh stop-video-stack
#   local-infra.sh diagnose
#   local-infra.sh stop

set -euo pipefail

COMPOSE_BASE="services/video/docker-compose.yml"
COMPOSE_CI="services/video/docker-compose.ci.yml"
FIXTURE_PATH="docs/qa-step10/fixtures/test_short.mp4"

log() {
  printf '[local-infra] %s\n' "$*"
}

warn() {
  printf '[local-infra] WARN: %s\n' "$*" >&2
}

fail() {
  printf '[local-infra] ERROR: %s\n' "$*" >&2
  exit 1
}

mask_value() {
  local val="${1:-}"
  if [[ -n "$val" && "${GITHUB_ACTIONS:-}" == "true" ]]; then
    printf '::add-mask::%s\n' "$val"
  fi
}

check_docker_and_cli() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "Docker CLI is not installed or not in PATH."
  fi

  local docker_ver
  if ! docker_ver="$(docker info --format '{{.ServerVersion}}' 2>/dev/null)"; then
    diagnose || true
    fail "Docker daemon is not running or not accessible."
  fi
  log "Docker daemon ready (server version: ${docker_ver})."

  if ! command -v supabase >/dev/null 2>&1; then
    diagnose || true
    fail "Supabase CLI is not installed or not in PATH."
  fi
  log "Supabase CLI ready ($(supabase --version | head -n 1))."
}

read_local_supabase_json() {
  local raw
  if ! raw="$(supabase status -o json 2>/dev/null)"; then
    return 1
  fi

  printf '%s' "$raw" | node -e '
const raw = require("fs").readFileSync(0, "utf8");
const data = JSON.parse(raw);
if (!data.API_URL || !data.SERVICE_ROLE_KEY) process.exit(2);
const u = new URL(data.API_URL);
if (!["127.0.0.1", "localhost"].includes(u.hostname)) {
  console.error("Refusing non-local API_URL host:", u.hostname);
  process.exit(3);
}
if (u.hostname.includes("supabase.co")) {
  console.error("Refusing remote Supabase URL.");
  process.exit(4);
}
const out = {
  apiUrl: data.API_URL.replace(/\/+$/, ""),
  port: u.port || (u.protocol === "https:" ? "443" : "80"),
  serviceRoleKey: data.SERVICE_ROLE_KEY,
  anonKey: data.ANON_KEY || ""
};
process.stdout.write(JSON.stringify(out));
'
}

check_local_supabase_once() {
  local parsed=""
  if ! parsed="$(read_local_supabase_json)"; then
    return 1
  fi
  if node -e '
(async () => {
  const d = JSON.parse(process.argv[1]);
  const [authRes, restRes] = await Promise.all([
    fetch(`${d.apiUrl}/auth/v1/health`),
    fetch(`${d.apiUrl}/rest/v1/videos?select=id&limit=1`, {
      headers: { apikey: d.serviceRoleKey, Authorization: `Bearer ${d.serviceRoleKey}` }
    })
  ]);
  process.exit(authRes.ok && restRes.ok ? 0 : 1);
})().catch(() => process.exit(1));
' "$parsed" 2>/dev/null; then
    LOCAL_SUPABASE_JSON="$parsed"
    return 0
  fi
  return 1
}

wait_for_local_supabase() {
  local max_attempts=20
  for _ in $(seq 1 "$max_attempts"); do
    if check_local_supabase_once; then
      return 0
    fi
    sleep 2
  done
  return 1
}

start_supabase() {
  check_docker_and_cli

  if check_local_supabase_once; then
    log "Local Supabase already running and verified."
  else
    log "Starting isolated local Supabase stack..."
    if ! supabase start; then
      diagnose || true
      fail "'supabase start' failed."
    fi

    if ! wait_for_local_supabase; then
      diagnose || true
      fail "Local Supabase started but readiness checks ('supabase status -o json', /auth/v1/health, /rest/v1/videos) failed."
    fi
  fi

  local api_url anon_key service_key
  api_url="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.apiUrl);' "$LOCAL_SUPABASE_JSON")"
  anon_key="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.anonKey);' "$LOCAL_SUPABASE_JSON")"
  service_key="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.serviceRoleKey);' "$LOCAL_SUPABASE_JSON")"

  mask_value "$service_key"
  mask_value "$anon_key"

  # Intentionally do NOT write VITE_SUPABASE_* into GITHUB_ENV here so production
  # build steps in the same job (e.g. release:hostinger) retain vars.VITE_SUPABASE_*.
  log "Verified local Supabase readiness at ${api_url} (strictly local loopback + migrated videos schema)."
}

start_video_stack() {
  check_docker_and_cli

  if [[ ! -f "$FIXTURE_PATH" ]]; then
    fail "Required video integration fixture is missing: $FIXTURE_PATH"
  fi

  if ! wait_for_local_supabase; then
    diagnose || true
    fail "Local Supabase must be running before starting the video Compose stack ('supabase status -o json' failed)."
  fi

  local api_url local_port service_key
  api_url="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.apiUrl);' "$LOCAL_SUPABASE_JSON")"
  local_port="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.port);' "$LOCAL_SUPABASE_JSON")"
  service_key="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.serviceRoleKey);' "$LOCAL_SUPABASE_JSON")"

  mask_value "$service_key"

  # Inside Docker bridge containers, reach host's Supabase Kong via host.docker.internal
  local docker_supabase_url="http://host.docker.internal:${local_port}"
  local ci_token_secret="ci-local-video-token-secret-32-chars-min-only"
  local ci_master_key="ci-local-video-master-key-32-chars-min-abcdef"
  local ci_ops_token="ci-local-service-role-token-for-caddy-ops"

  export CI_VIDEO_SUPABASE_URL="$docker_supabase_url"
  export CI_VIDEO_SUPABASE_SERVICE_ROLE_KEY="$service_key"
  export CI_VIDEO_TOKEN_SECRET="$ci_token_secret"
  export CI_VIDEO_MASTER_KEY="$ci_master_key"
  export CI_VIDEO_SERVICE_ROLE_TOKEN="$ci_ops_token"

  if [[ -n "${GITHUB_ENV:-}" ]]; then
    {
      echo "VIDEO_TOKEN_SECRET=${ci_token_secret}"
      echo "VIDEO_MASTER_KEY=${ci_master_key}"
      echo "SERVICE_ROLE_TOKEN=${ci_ops_token}"
      echo "REQUIRE_CADDY_INTEGRATION=true"
    } >> "$GITHUB_ENV"
  fi

  log "Building & starting video integration Compose stack wired to ${docker_supabase_url}..."
  if ! docker compose -f "$COMPOSE_BASE" -f "$COMPOSE_CI" up -d --build; then
    diagnose || true
    fail "Failed to start services/video Docker Compose stack."
  fi

  log "Waiting for Caddy + video-api health on http://localhost:8090/health..."
  local caddy_ok=0
  for _ in $(seq 1 30); do
    local health_json
    if health_json="$(curl -sf http://localhost:8090/health 2>/dev/null)"; then
      if node -e 'const h=JSON.parse(process.argv[1]); process.exit(h.status==="ok" && h.redis==="connected" ? 0 : 1);' "$health_json"; then
        caddy_ok=1
        break
      fi
    fi
    sleep 2
  done
  if [[ "$caddy_ok" != "1" ]]; then
    diagnose || true
    fail "Caddy / video-api / Redis stack failed to become healthy on http://localhost:8090/health."
  fi

  log "Verifying tusd OPTIONS routing through Caddy..."
  local tus_status
  tus_status="$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS http://localhost:8090/files/ \
    -H 'Origin: http://localhost:5174' \
    -H 'Access-Control-Request-Method: PATCH' \
    -H 'Access-Control-Request-Headers: authorization,upload-token,upload-offset,content-type' || true)"
  if [[ "$tus_status" != "200" && "$tus_status" != "204" ]]; then
    diagnose || true
    fail "Caddy -> tusd OPTIONS /files/ check failed with HTTP ${tus_status}."
  fi

  log "Verifying container-to-local-Supabase connectivity from naman-video-api..."
  if ! docker exec naman-video-api node -e "fetch('${docker_supabase_url}/auth/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"; then
    diagnose || true
    fail "naman-video-api container cannot reach local Supabase at ${docker_supabase_url}."
  fi

  log "Video Compose stack ready: Caddy (:8090), tusd, video-api, worker, Redis -> local Supabase (${api_url})."
}

diagnose() {
  log "=== Safe Local Infrastructure Diagnostics (Secrets Redacted) ==="
  df -h . || true

  if command -v docker >/dev/null 2>&1; then
    log "--- Docker containers ---"
    docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' || true
    if [[ -f "$COMPOSE_BASE" ]]; then
      log "--- Video Compose logs (tail 40) ---"
      docker compose -f "$COMPOSE_BASE" logs --tail=40 2>/dev/null || true
    fi
  else
    warn "Docker binary unavailable during diagnostics."
  fi

  if command -v supabase >/dev/null 2>&1; then
    log "--- Supabase CLI status (endpoints only) ---"
    local raw
    if raw="$(supabase status -o json 2>&1)"; then
      printf '%s' "$raw" | node -e '
try {
  const s = JSON.parse(require("fs").readFileSync(0, "utf8"));
  console.log(JSON.stringify({
    API_URL: s.API_URL || null,
    GRAPHQL_URL: s.GRAPHQL_URL || null,
    STUDIO_URL: s.STUDIO_URL || null,
    hasServiceRoleKey: Boolean(s.SERVICE_ROLE_KEY),
    hasAnonKey: Boolean(s.ANON_KEY)
  }, null, 2));
} catch (err) {
  console.log("Raw non-JSON status unavailable");
}
' || true
    else
      warn "supabase status exited non-zero."
    fi
  else
    warn "Supabase CLI unavailable during diagnostics."
  fi
}

stop_video_stack() {
  log "Stopping local video Compose stack..."
  if command -v docker >/dev/null 2>&1 && [[ -f "$COMPOSE_BASE" ]]; then
    docker compose -f "$COMPOSE_BASE" down -v --remove-orphans || true
  fi
}

stop_infra() {
  stop_video_stack
  log "Stopping local Supabase containers..."
  if command -v supabase >/dev/null 2>&1; then
    supabase stop --no-backup || supabase stop || true
  fi
  log "Local CI infrastructure cleanup complete."
}

ACTION="${1:-}"
case "$ACTION" in
  start-supabase) start_supabase ;;
  start-video-stack) start_video_stack ;;
  stop-video-stack) stop_video_stack ;;
  diagnose) diagnose ;;
  stop) stop_infra ;;
  *) fail "Unknown subcommand '${ACTION}'. Expected: start-supabase | start-video-stack | stop-video-stack | diagnose | stop" ;;
esac
