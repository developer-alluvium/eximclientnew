const AUTH_ONLY_PREFIXES = [
  "/login",
  "/user/login",
  "/admin/login",
  "/superadmin/login",
  "/user/register",
  "/verify-email",
  "/reset-password",
];

/**
 * Extract pathname + search + hash from a react-router location or string.
 */
export function getFullPath(locationOrString) {
  if (!locationOrString) return "";
  if (typeof locationOrString === "string") return locationOrString;
  const pathname = locationOrString.pathname || "";
  const search = locationOrString.search || "";
  const hash = locationOrString.hash || "";
  return `${pathname}${search}${hash}`;
}

/**
 * Validate that a redirect target is a safe internal app route (prevents open redirects
 * and redirect loops back to auth pages).
 */
export function getSafeRedirectTarget(candidate, fallback = "/") {
  const raw = typeof candidate === "string" ? candidate.trim() : getFullPath(candidate).trim();
  if (!raw) return fallback;

  // Allow only relative same-origin paths starting with a single "/"
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return fallback;
  }

  // Reject control characters or scheme injections before query/hash
  const pathOnly = raw.split(/[?#]/)[0];
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathOnly)) {
    return fallback;
  }

  const isAuthPage = AUTH_ONLY_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
  if (isAuthPage) {
    return fallback;
  }

  return raw;
}

/**
 * Build a login route that preserves the user's intended destination via ?redirect=...
 */
export function buildLoginUrl(loginBasePath, locationOrTarget) {
  const target = getSafeRedirectTarget(locationOrTarget, "");
  if (!target || target === "/") {
    return loginBasePath;
  }
  return `${loginBasePath}?redirect=${encodeURIComponent(target)}`;
}

/**
 * Resolve the safest post-login destination from ?redirect=... query param or location.state.from.
 */
export function resolvePostLoginTarget(location, fallback = "/") {
  const params = new URLSearchParams(location?.search || "");
  const queryRedirect = params.get("redirect");
  if (queryRedirect) {
    return getSafeRedirectTarget(queryRedirect, fallback);
  }
  if (location?.state?.from) {
    return getSafeRedirectTarget(location.state.from, fallback);
  }
  return fallback;
}
