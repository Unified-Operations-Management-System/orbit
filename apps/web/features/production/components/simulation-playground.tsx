"use client";

import { FactorySimulationEditor } from "@orbit/simulation-ui";
import { authHeaders, useRole } from "@/lib/role";

/**
 * Host wrapper for the vendored factory_core simulation editor.
 *
 * The editor is storage- and transport-agnostic: it takes `fetchFn`
 * for host injection. Orbit supplies a fetch that targets the
 * same-origin /api rewrite (see next.config.ts) and attaches the
 * signed-in member's bearer token, so runs go through the
 * authenticated Go API like every other screen. Designs persist in
 * browser storage under an Orbit-namespaced prefix.
 *
 * The tab is owner-only in the sidebar (founders); this guard is the
 * same rule applied to direct URL visits. The API enforces
 * authentication for every call.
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

  const fetchFn: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(authHeaders(role))) {
      headers.set(key, value);
    }
    return fetch(input, { ...init, headers });
  };

  return (
    <FactorySimulationEditor
      runEndpoint="/api/simulation/runs"
      verifyEndpoint="/api/simulation/verify"
      fetchFn={fetchFn}
      storageKeyPrefix="orbit-simulation:"
    />
  );
}
