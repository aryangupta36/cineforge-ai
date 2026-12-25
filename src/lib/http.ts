export function checkOrigin(request: Request): Response | null {
  // Next may normalize request.url to localhost even when the browser uses
  // 127.0.0.1. The actual Host header identifies the browser-facing origin.
  const host = request.headers.get("host") || new URL(request.url).host;
  let expected: URL;
  try {
    expected = new URL(`http://${host}`);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(expected.hostname) || expected.host !== host) {
      throw new Error("Non-local host");
    }
  } catch {
    return Response.json({ error: "Use the local studio address." }, { status: 403 });
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== expected.origin) {
    return Response.json({ error: "Cross-origin writes are not allowed." }, { status: 403 });
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Cross-site writes are not allowed." }, { status: 403 });
  }
  return null;
}
