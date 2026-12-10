import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-transport";

const CLIENT_METADATA_URL = "https://chatgpt.com/oauth/client.json";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CIMD client metadata fetcher", () => {
  it("lets a 304 Not Modified through so cached revalidation works", async () => {
    const response = new Response(null, {
      status: 304,
      statusText: "Not Modified",
      headers: { etag: '"abc123"' },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

    const result = await fetchClientMetadataResource(CLIENT_METADATA_URL, {
      method: "GET",
      headers: { "if-none-match": '"abc123"' },
    });

    expect(result.status).toBe(304);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    // Better Auth passes the revalidation header through `init`; we must not drop it.
    expect((init.headers as Record<string, string>)["if-none-match"]).toBe('"abc123"');
  });

  for (const status of [301, 302, 303, 307, 308] as const) {
    it(`refuses a ${status} redirect`, async () => {
      const response = new Response("{}", {
        status,
        headers: { location: "https://evil.example/steal" },
      });
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

      await expect(fetchClientMetadataResource(CLIENT_METADATA_URL)).rejects.toThrow(
        `Refusing ${status} redirect`,
      );

      // We must not follow the redirect: the single fetch was the manual one.
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  }
});
