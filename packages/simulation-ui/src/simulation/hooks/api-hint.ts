/**
 * API endpoint helpers shared by the editor storage and run-flow hooks.
 * `defaultFetchFn` is the default transport adapter: the only place the
 * editor hooks call the global `fetch` directly. Hosts may inject a
 * different `fetchFn` prop instead (W-INJ seam, preserved from the
 * original editor component).
 */

export const API_STARTUP_HINT =
  "open http://localhost:3000, ensure Go API on :8080 with FACTORY_ALLOWED_ORIGIN=http://localhost:3000.";

export const defaultFetchFn: typeof fetch = (input, init) => fetch(input, init);

export function withApiHint(
  endpoint: string,
  detail: string,
  apiHint?: string,
): string {
  return `${detail} (endpoint: ${endpoint}). ${apiHint ?? API_STARTUP_HINT}`;
}

export function getApiBase(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "";
  }
}

export function getHealthUrl(endpoint: string): string | undefined {
  const base = getApiBase(endpoint);
  return base ? `${base}/healthz` : undefined;
}
