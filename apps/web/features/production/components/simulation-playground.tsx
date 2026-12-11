"use client";

import { FactorySimulationEditor, TooltipProvider } from "@orbit/simulation-ui";
import { authHeaders, useRole } from "@/lib/role";

/**
 * Host wrapper for the vendored factory_core simulation editor.
 *
 * The editor is storage- and transport-agnostic: it takes `fetchFn`
 * for host injection. Orbit supplies a fetch that targets the
 * same-origin /api rewrite (see next.config.ts) and attaches the
 * signed-in member's bearer token — only for /api/simulation/* URLs,
 * never to arbitrary endpoints the editor might be handed. Designs
 * persist in browser storage under an Orbit-namespaced prefix.
 *
 * Error-shape glue: the vendored hooks read factory_core-style
 * `body.error`, while Orbit's API returns RFC 9457 Problem bodies
 * (`detail`) and VerificationResult diagnostics. When an error
 * response has no `error` field, synthesize one from `detail` (with
 * the body-limit message capitalized to match the editor's prefix
 * checks) or from the first structured diagnostic, so founder-facing
 * feedback keeps the server's actionable message.
 *
 * The tab is owner-only in the sidebar (founders); this guard is the
 * same rule applied to direct URL visits. The API enforces it too
 * (401 anonymous / 403 non-owner on every simulation route).
 */
export function SimulationPlayground() {
  const { role, ready } = useRole();

  if (!ready) {
    return null;
  }
  if (role !== "owner") {
    return (
      <p className="px-1 py-6 text-sm text-neutral-600">
        The simulation playground is available to company owners. Sign in as an
        owner to design and run factory simulations.
      </p>
    );
  }

  const fetchFn: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(init?.headers);
    if (url.startsWith("/api/simulation/")) {
      for (const [key, value] of Object.entries(authHeaders(role))) {
        headers.set(key, value);
      }
    }
    const response = await fetch(input, { ...init, headers });
    if (response.ok) {
      return response;
    }
    try {
      const data: unknown = await response.clone().json();
      if (data !== null && typeof data === "object" && !("error" in data)) {
        let error: string | undefined;
        const detail = (data as { detail?: unknown }).detail;
        if (typeof detail === "string" && detail !== "") {
          error = /^request body/i.test(detail)
            ? "Request body too large."
            : detail;
        } else {
          const errors = (data as { errors?: unknown }).errors;
          if (Array.isArray(errors) && errors.length > 0) {
            const first: unknown = errors[0];
            if (typeof first === "string" && first !== "") {
              error = first;
            } else if (
              first !== null &&
              typeof first === "object" &&
              typeof (first as { message?: unknown }).message === "string"
            ) {
              error = (first as { message: string }).message;
            }
          }
        }
        if (error !== undefined) {
          return new Response(JSON.stringify({ ...data, error }), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
      }
    } catch {
      // Non-JSON error body: pass the original response through.
    }
    return response;
  };

  return (
    <TooltipProvider>
      <FactorySimulationEditor
        runEndpoint="/api/simulation/runs"
        verifyEndpoint="/api/simulation/verify"
        fetchFn={fetchFn}
        storageKeyPrefix="orbit-simulation:"
      />
    </TooltipProvider>
  );
}
