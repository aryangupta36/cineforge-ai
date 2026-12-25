import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOrigin } from "../src/lib/http";

test("permits a browser-facing loopback origin even if Next normalizes the URL", () => {
  const request = new Request("http://localhost:3000/api/projects", { headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" } });
  assert.equal(checkOrigin(request), null);
});

test("rejects remote origins, non-local hosts, and mismatched ports", () => {
  const cases: Record<string, string>[] = [
    { host: "127.0.0.1:3000", origin: "https://remote.example" },
    { host: "127.0.0.1:3000", origin: "http://127.0.0.1:9999" },
    { host: "remote.example", origin: "http://remote.example" },
    { host: "localhost:3000", "sec-fetch-site": "cross-site" },
  ];
  for (const headers of cases) {
    const request = new Request("http://localhost:3000/api/projects", { headers });
    assert.equal(checkOrigin(request)?.status, 403);
  }
});
