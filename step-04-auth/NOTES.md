Live MCP URL: https://learn-mcp-step-04.moaviz-siddique.workers.dev/mcp

## SSO (Better Auth `@better-auth/sso`) and how it fits the MCP OAuth sign-in

This step adds Better Auth's `sso()` plugin (`@better-auth/sso`) so a company can register its own OIDC (or SAML 2.0) identity provider and staff can sign in with the company account they already have.

How the two sign-ins fit together (they solve different parts of the same flow):

1. **MCP OAuth (what Claude/ChatGPT use).** The MCP client connects to `/mcp`, gets a `401` with `WWW-Authenticate` pointing at the protected-resource metadata, discovers the authorization server, and starts an OAuth 2.1 authorization-code + PKCE flow. This server's `mcp()` plugin is the OAuth server that issues the access token for this MCP resource (`aud` = `<origin>/mcp`).
2. **SSO (how the person proves who they are).** On the sign-in page, the user can choose "Sign in with your company (SSO)". The SSO plugin redirects them to their company's IdP (Okta/Entra/etc.), the IdP authenticates them (including MFA/policies the company controls), and the user returns to this server with a Better Auth session.
3. **Back to MCP OAuth.** After the SSO session is established, the flow resumes the original signed OAuth authorization request (`/api/auth/oauth2/authorize?...signed query...`), the user consents, and the `mcp()` plugin mints **this server's own access token** for the MCP client. The IdP's token/assertion is never forwarded to Claude, ChatGPT, or the MCP server.
4. **Our rules still decide access.** SSO only proves identity. The `org_id` claim is set from a membership lookup (`customAccessTokenClaims`), the role is re-read from D1 on every tool call (`resolveTenant`), and tenant/note isolation uses `org:<orgId>:user:<userId>:...` keys derived from the verified token. SSO does not bypass those checks.

SSO registration/provisioning notes: `ssoProvider` rows can be registered through Better Auth's SSO endpoints (e.g. `POST /api/auth/sso/register`, session required). A provider can be linked to an organization; with `organizationProvisioning` enabled the SSO user is provisioned as a member of that org. Because this step also creates a personal org on user creation, token org selection prefers an SSO-linked organization membership, then falls back to the earliest membership.

## Enterprise-Managed Authorization (MCP extension) vs SSO, and ID-JAG

Read: https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization (and the step's auth extensions overview).

**How it differs from SSO**

- **SSO** authenticates a person into this auth server (interactive browser sign-in). The MCP client still runs the normal MCP OAuth flow against our auth server, and the user sees sign-in/consent. SSO answers "who is this person?"
- **Enterprise-Managed Authorization** is different: the *enterprise IdP* (Okta/Entra/etc.) centrally decides whether an employee may use an MCP server. The MCP client authenticates the user with the enterprise IdP, exchanges that identity assertion for an **ID-JAG** (Identity Assertion JWT Authorization Grant, token exchange RFC 8693), then presents the ID-JAG to the MCP server's authorization server using the JWT bearer grant (`urn:ietf:params:oauth:grant-type:jwt-bearer`) to get an MCP access token. No per-user MCP consent screen is required in that flow; access is controlled by enterprise policy. It answers "is this employee allowed to use this MCP server, under which org policy?"

**What our auth server would need to accept an ID-JAG (not built)**

To accept an ID-JAG, our authorization server would need to:

1. Expose/support the JWT bearer grant at the token endpoint for ID-JAGs (RFC 7523 / identity-assertion authz grant profile used by MCP).
2. Trust configured enterprise IdPs (per tenant/company): store each IdP's issuer, JWKS/discovery URL, client/audience mapping, and allowed MCP resource.
3. Validate the ID-JAG JWT: verify signature against the IdP's published JWKS keys (`kid`), check `iss` (trusted IdP), `aud` (this authorization server / expected audience), `exp`/`nbf`/`iat` (fresh, not expired), and required claims (`sub`, resource/client binding as specified).
4. Map identity to a local user + company: use `sub` as the stable external identifier (link table), and use verified `email` only as a fallback for linking an existing account when appropriate; resolve the tenant/company from the trusted IdP registration / org mapping (never from client-supplied free-form org input).
5. Enforce local authorization rules: confirm the mapped user is a member of the mapped company and is allowed (role/policy), then issue **our own** MCP access token (aud=`/mcp`, our `org_id` claim, no role in token, short-lived) for the requested resource/scopes.
6. Audit/deny clearly when the IdP, signature, audience, expiry, tenant mapping, or membership check fails.

**Better Auth support (checked)**

I checked the installed Better Auth 1.7.30 / `@better-auth/oauth-provider` / `@better-auth/mcp` packages (and searched the source for `jwt-bearer`, `id-jag`, `identity_assertion`): there is no ID-JAG / JWT-bearer identity-assertion grant handling. Better Auth does **not** support Enterprise-Managed Authorization ID-JAG exchange yet, so I did **not** build it. SSO (`@better-auth/sso`) is the supported path here and is added.

## Reflection (fill in, in your own words)

- What I learned: I learned how an MCP server acts as an OAuth-protected resource: it returns a 401 with resource metadata, the client signs in through Better Auth, and every tool call gets a verified identity (user, company, role read fresh from D1) instead of trusting tool arguments.
- What was hard and how I got past it: The hardest part was wiring the OAuth flow details (signed oauth_query, resource/audience on tokens, and per-user KV isolation) without leaking data across users; I got past it by testing the full flow locally, adding auth/tenant tests, and checking the 401/role/membership cases step by step.
- What I will learn next on my own: I will learn how to connect a real company SSO IdP (OIDC/SAML) end to end and how to design the tenant-to-IdP mapping safely before enabling it for real users.
