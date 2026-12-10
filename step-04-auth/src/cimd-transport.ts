import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * A metadata document is a small JSON file. Anything larger is either not a
 * document or an attempt to make us hold memory we did not agree to.
 */
const MAX_METADATA_BYTES = 256 * 1024;

/**
 * Reject URLs that cannot be a public HTTPS document.
 *
 * Better Auth validates the `client_id` URL itself before calling us. This
 * check also covers discovery-owned resources such as `jwks_uri`, and keeps a
 * malformed value from ever reaching the network.
 */
function assertPublicHttpsUrl(url: URL): void {
  if (url.protocol !== "https:") {
    throw new Error("Client metadata URLs must use https");
  }
  if (url.username || url.password) {
    throw new Error("Client metadata URLs must not carry credentials");
  }
  if (url.hash) {
    throw new Error("Client metadata URLs must not carry a fragment");
  }

  const host = url.hostname.toLowerCase();
  const isIpv6Literal = host.startsWith("[") || host.includes(":");
  const isIpv4Literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isSingleLabel = !host.includes(".");

  if (isIpv6Literal || isIpv4Literal) {
    throw new Error("Client metadata URLs must name a host, not an IP address");
  }
  if (isSingleLabel || /(^|\.)(localhost|local|internal|localdomain)$/.test(host)) {
    throw new Error(`Refusing a non-public client metadata host: ${host}`);
  }
}

/**
 * Cut the response body off at `MAX_METADATA_BYTES`, so a slow or endless
 * document cannot be pulled into the Worker's memory.
 */
function capBody(response: Response): Response {
  if (!response.body) return response;

  let seen = 0;
  const capped = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > MAX_METADATA_BYTES) {
          controller.error(new Error("Client metadata document is too large"));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );

  return new Response(capped, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * The transport Better Auth calls to read a Client ID Metadata Document (and
 * discovery-owned resources such as `jwks_uri`).
 *
 * Why this exists: the documented Node transport resolves a hostname once,
 * refuses non-public addresses, pins the approved address and refuses
 * redirects. A Worker cannot inspect a connected peer or pin an address, so
 * the strongest equivalent available here is to require HTTPS, refuse
 * redirects explicitly, cap the body, and let Cloudflare's egress be the
 * network boundary. That gap is recorded in NOTES.md rather than hidden.
 *
 * `init` (method, headers such as If-None-Match, and the abort signal) is
 * passed through by Better Auth, so a 304 Not Modified must reach it as a
 * successful response: the plugin revalidates a cached document that way.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (
  input,
  init,
) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
  );
  assertPublicHttpsUrl(url);

  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    throw new Error(`Client metadata transport only supports GET and HEAD, not ${method}`);
  }

  // `redirect: "manual"` makes fetch hand back the 3xx instead of following
  // it. Following one would let a document move us to a host we never checked.
  const response = await fetch(url, { ...init, method, redirect: "manual" });

  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    await response.body?.cancel();
    throw new Error(
      `Refusing ${response.status} redirect from client metadata host ${url.hostname}`,
    );
  }

  // A HEAD request and a 304 have no document to cap.
  if (method === "HEAD" || response.status === 304) return response;

  return capBody(response);
};
