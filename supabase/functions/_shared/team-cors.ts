// Shared strict CORS and origin helpers for administrative Edge Functions

function normalizeRootDomain(raw?: string): string {
  return (raw || "abrainoconscious.com")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
}

export function isAllowedTeamOrigin(origin: string | null, rawRootDomain?: string): boolean {
  if (!origin) return true; // Non-browser / server-to-server invocations omit Origin
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const root = normalizeRootDomain(rawRootDomain);

  if (parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }

  return (
    host === root ||
    host === `app.${root}` ||
    host === `admin.${root}` ||
    host === `www.${root}`
  );
}

export function buildTeamCorsHeaders(origin: string | null, rawRootDomain?: string): Record<string, string> {
  const allowed = isAllowedTeamOrigin(origin, rawRootDomain);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
  if (allowed && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}
