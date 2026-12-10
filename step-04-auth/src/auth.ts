import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-transport";

/**
 * The claim that names the company (tenant) a token was minted for.
 *
 * OAuth access tokens are JWTs, and RFC 9068 asks custom claims to use
 * collision-resistant, URL-shaped names. Deriving the name from our own origin
 * keeps that promise without pretending we own an example.com.
 */
export function orgClaimName(origin: string): string {
  return `${origin}/claims/org_id`;
}

/**
 * The one endpoint the sign-up hook calls. Typing it separately from
 * `Auth["api"]` keeps `Auth` (which is derived from `createAuth`) from
 * referring to itself.
 */
type OrganizationCreator = (input: {
  body: { name: string; slug: string; userId: string };
}) => Promise<unknown>;

/**
 * What `createAuth` needs, gathered by the caller.
 *
 * The database is not read from a global on purpose: the Worker passes its D1
 * binding, while `auth.cli.ts` passes a local SQLite database so Better Auth's
 * CLI can generate the schema outside a Worker (D1 cannot be reached from
 * Node). Both are SQLite, so the generated SQL is the schema D1 gets.
 */
export type AuthConfig = {
  /** Public origin Better Auth builds discovery and redirect URLs from. */
  baseURL: string;
  secret: string;
  database: D1Database | import("node:sqlite").DatabaseSync;
  /**
   * The company the user belongs to, read from the membership table when a
   * token is minted. Returns nothing for a user with no membership yet.
   */
  findOrganizationId: (userId: string) => Promise<string | null | undefined>;
};

/**
 * Build Better Auth for one set of bindings.
 *
 * It holds no connections and opens no sockets, so the Worker creates it once
 * per isolate and reuses it for every request.
 */
export function createAuth({ baseURL, secret, database, findOrganizationId }: AuthConfig) {
  const origin = new URL(baseURL).origin;

  // `databaseHooks` run after the user row exists, but the hook is written
  // before the instance is: this holder is filled in below, once `betterAuth`
  // returns, so the hook can call our own organization endpoint.
  let createOrganization: OrganizationCreator;

  const auth = betterAuth({
    // Shown on the consent screen as the application asking for access.
    appName: "Stockroom notes",

    // The public origin clients reach. Better Auth derives every discovery
    // URL, redirect URI and token issuer from it, so it must match the URL a
    // person typed into Claude or ChatGPT, not the Worker's internal name.
    baseURL,

    // Signs sessions and JWTs. A real secret in `.dev.vars`, a Wrangler secret
    // when deployed. Rotating it invalidates every session and token.
    secret,

    // Better Auth detects the database from the object itself: D1 and
    // node:sqlite both speak SQLite, so no ORM or connection string is needed.
    database,

    // Requests whose Origin header names another site are rejected. This is
    // the CSRF/redirect barrier for the sign-in pages we host ourselves.
    trustedOrigins: [origin],

    // The JWT plugin exposes `/token`, which mints a session JWT signed with
    // the same keys as access tokens. Left on, a resource server that checks
    // only signature, issuer and audience could accept that session token as
    // an OAuth access token. MCP clients get tokens from `/oauth2/token`, so
    // the route is simply closed.
    disabledPaths: ["/token"],

    // One sign-in method for this step: an email and a password, hashed by
    // Better Auth and stored in D1. No email is sent, so there is no
    // verification or reset flow to configure yet.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
    },

    // Workers do not forward the client address in X-Forwarded-For, which
    // Better Auth reads by default. Cloudflare sets CF-Connecting-IP, so rate
    // limiting and the session's recorded IP use that instead of one shared
    // bucket for every visitor.
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },

    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company from their first second. Creating
          // it here, rather than on first tool call, means a token can always
          // name one. The organization plugin assigns `creatorRole`, so this
          // person is the company's admin.
          after: async (user) => {
            await createOrganization({
              body: {
                name: `${user.name?.trim() || user.email}'s company`,
                // Slugs must be unique and URL-safe; a UUID cannot collide
                // with another company or need renaming when a person's name
                // changes.
                slug: `org-${crypto.randomUUID()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },

    plugins: [
      // Provides the signing keys for access tokens and the JWKS the resource
      // server verifies them with. The `set-auth-jwt` header is the second way
      // this plugin hands a session JWT to a browser; the MCP plugin needs
      // neither, so it is turned off too.
      jwt({ disableSettingJwtHeader: true }),

      // Companies, members and roles. `creatorRole: "admin"` keeps this step
      // to the two roles it teaches: whoever signs up creates their company as
      // its admin, and anyone invited later is a member by default.
      organization({ creatorRole: "admin" }),

      // The OAuth 2.1 authorization server, configured for MCP: it serves the
      // protected-resource metadata, binds tokens to `resource`, and is the
      // only OAuth provider in this app (adding `oauthProvider()` beside it
      // would register the plugin twice).
      mcp({
        // Where `/oauth2/authorize` sends a person who is not signed in, and
        // where it asks for consent. Both pages are served by this Worker.
        loginPage: "/sign-in",
        consentPage: "/consent",

        // The canonical identifier of this MCP server: the URL clients call.
        // Tokens carry it as `aud`, the protected-resource metadata publishes
        // it, and `requireMcpAuth` will demand it back. HTTP is allowed only
        // on loopback, which is why local dev uses localhost.
        resource: `${origin}/mcp`,

        // Client ID Metadata Documents are the preferred way for a client to
        // identify itself in the 2026-07-28 spec, so they are on. Dynamic
        // client registration stays available for clients that have not moved
        // yet; without these two flags Better Auth advertises no registration
        // endpoint at all.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Some older clients register a localhost or custom-scheme redirect
        // without saying whether they are a web or native app. `infer` reads
        // that from the redirect URI instead of rejecting it.
        clientRegistrationDefaultApplicationType: "infer",

        // The scopes a client may ask for default to the OIDC four: openid,
        // profile, email and offline_access (the last one for refresh tokens).
        // There are no business scopes in this step, so no override is needed.

        // Run when an access token is minted. The company is read from the
        // membership table, never from anything the client sent, and written
        // into the token as a namespaced claim. The role is deliberately not
        // here: roles change and tokens do not, so the server re-reads the
        // role on every request.
        customAccessTokenClaims: async ({ user }) => {
          if (!user) return {};

          const organizationId = await findOrganizationId(user.id);
          return organizationId ? { [orgClaimName(origin)]: organizationId } : {};
        },
      }),

      // Client ID Metadata Documents. `mcp-2026-07-28` adds the two fields the
      // MCP profile requires (client_name and redirect_uris) on top of the
      // draft's validation. The transport is ours because the Node one cannot
      // run on Workers; see cimd-transport.ts.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),

      // Single sign-on: a company can register its own OIDC or SAML identity
      // provider so staff sign in with the company account they already have.
      // SSO only proves who the person is. It does NOT change what they may do:
      // the MCP plugin still mints this server's own token (audience = /mcp),
      // the org_id claim still comes from our membership lookup, and the role is
      // still re-read from D1 on every request. The company's IdP token is never
      // forwarded to the MCP client or the connector.
      //
      // When a provider is linked to an organization, org provisioning gives the
      // SSO user membership in that company (member by default). Our personal-org
      // hook still runs on user creation, so findOrganizationId must prefer an
      // SSO-linked company over the personal one when both exist.
      sso({
        organizationProvisioning: {
          disabled: false,
          defaultRole: "member",
        },
      }),
    ],
  });

  createOrganization = auth.api.createOrganization;
  return auth;
}

/**
 * The type of the object `createAuth` returns: the Better Auth instance, with
 * `api`, `$context` and `handler` typed for the plugins configured above.
 */
export type Auth = ReturnType<typeof createAuth>;
