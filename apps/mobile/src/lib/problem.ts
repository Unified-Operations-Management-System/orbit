// Shared by every feature that calls the API (moved from features/hr/api.ts).

/**
 * A readable message from an API error: the field message for 422, the detail for
 * 409/404, and "not saved" when the request never reached the server.
 */
export function problemMessage(err: unknown): string {
  if (err instanceof Error) return "Not saved. Check your connection and try again.";
  if (err && typeof err === "object") {
    const p = err as { detail?: string; errors?: { message: string }[] };
    if (p.errors?.length) return p.errors.map((e) => e.message.charAt(0).toUpperCase() + e.message.slice(1)).join(" ");
    if (p.detail) return p.detail.charAt(0).toUpperCase() + p.detail.slice(1) + ".";
  }
  return "Something went wrong. Try again.";
}
