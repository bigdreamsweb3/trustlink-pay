/** Surface the server's own message for a failed request; keep the status in a fallback. */
export async function tsnRequestFailure(response: Response): Promise<string> {
  let body: unknown = null;
  try { body = await response.json(); } catch { /* non-JSON bodies are replaced below */ }
  const detail = body && typeof body === "object" ? (body as { detail?: unknown }).detail : null;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  return `TSN request failed (${response.status})`;
}
