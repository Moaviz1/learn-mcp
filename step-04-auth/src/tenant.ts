import type { AuthInfo, CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { orgClaimName } from "./auth";

/**
 * Who is calling a tool, and for which company.
 *
 * `userId` and `orgId` come from the access token that `requireMcpAuth`
 * verified on this request. `role` does not: roles change, tokens do not, so it
 * is read from the membership row every time a tool asks for it.
 */
export type Tenant = {
  userId: string;
  orgId: string;
  role: string;
  scopes: readonly string[];
};

/** A problem the caller can act on, such as a stale token or a removed membership. */
export class TenantError extends Error {}

/**
 * Turn the verified JWT payload into the `AuthInfo` the MCP handler shows to
 * tool handlers as `ctx.http.authInfo`.
 *
 * The handler does no verification of its own; it trusts what we pass. So this
 * is the only bridge between "the token signature checked out" and "a tool can
 * read who is calling".
 */
export function toAuthInfo(token: string, claims: Record<string, unknown>): AuthInfo {
  const scopes =
    typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];

  const clientId =
    typeof claims.client_id === "string"
      ? claims.client_id
      : typeof claims.azp === "string"
        ? claims.azp
        : "unknown";

  return {
    token,
    clientId,
    scopes,
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    // Every claim, including our company claim, so tools never need the raw
    // token and never take an org id from a tool argument.
    extra: claims,
  };
}

/**
 * Read the caller's identity, then confirm the company is still theirs.
 *
 * The company comes from the token the client was given when it connected; the
 * role comes from D1 now. A user removed from the company, or demoted, gets the
 * new answer on their very next call instead of keeping the old one until the
 * token expires.
 */
export async function resolveTenant(ctx: ServerContext): Promise<Tenant> {
  const authInfo = ctx.http?.authInfo;

  if (!authInfo) {
    throw new TenantError(
      "This tool needs a signed-in user. Reconnect the server in Claude or ChatGPT and sign in.",
    );
  }

  const userId = authInfo.extra?.sub;
  const orgId = authInfo.extra?.[orgClaimName(new URL(env.BETTER_AUTH_URL).origin)];

  if (typeof userId !== "string" || typeof orgId !== "string") {
    throw new TenantError(
      "The access token does not name a user and a company. Sign out of the connector and connect again.",
    );
  }

  const member = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ? AND organizationId = ?",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();

  if (!member) {
    throw new TenantError(
      "You are no longer a member of this company. Ask an admin to invite you again, then reconnect.",
    );
  }

  return { userId, orgId, role: member.role, scopes: authInfo.scopes };
}

/**
 * Run a tool body with the caller's tenant, turning an expected auth problem
 * into a readable tool error.
 *
 * A thrown error would become a JSON-RPC internal error, which the model cannot
 * explain to the user. A tool result with `isError` is the shape the protocol
 * reserves for "the tool ran and refused".
 */
export async function withTenant(
  ctx: ServerContext,
  run: (tenant: Tenant) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await run(await resolveTenant(ctx));
  } catch (error) {
    if (error instanceof TenantError) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
    throw error;
  }
}
