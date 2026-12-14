/**
 * The two pages Better Auth sends a person to: sign in and consent.
 *
 * They are plain HTML with one small script, served by the Worker. No
 * framework, no third-party assets and a strict Content-Security-Policy, so
 * the page that handles a password has as little to go wrong as possible.
 */

/** Escape text before it goes into HTML; every value below comes from a request. */
const e = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );

const STYLE = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    font: 16px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: Canvas; color: CanvasText; padding: 24px;
  }
  main {
    width: 100%; max-width: 26rem; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent);
    border-radius: 12px; padding: 28px; background: Canvas;
  }
  h1 { font-size: 1.35rem; margin: 0 0 4px; }
  p { margin: 0 0 16px; }
  .muted { color: color-mix(in srgb, CanvasText 65%, transparent); font-size: 0.9rem; }
  label { display: block; margin: 12px 0 4px; font-size: 0.9rem; font-weight: 600; }
  input {
    width: 100%; padding: 10px 12px; font: inherit; color: inherit; background: Canvas;
    border: 1px solid color-mix(in srgb, CanvasText 30%, transparent); border-radius: 8px;
  }
  .actions { display: flex; gap: 8px; margin-top: 20px; }
  button {
    flex: 1; padding: 10px 14px; font: inherit; font-weight: 600; border-radius: 8px;
    border: 1px solid color-mix(in srgb, CanvasText 30%, transparent);
    background: Canvas; color: CanvasText; cursor: pointer;
  }
  button[data-primary] { background: CanvasText; color: Canvas; border-color: CanvasText; }
  button:disabled { opacity: 0.55; cursor: progress; }
  ul { margin: 0 0 16px; padding-left: 20px; }
  #status { min-height: 1.5em; margin: 12px 0 0; font-size: 0.9rem; }
  #status[data-error] { color: #b3261e; }
  code { font: 0.85em ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
`;

function layout(page: "sign-in" | "consent" | "error", title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${e(title)}</title>
<style>${STYLE}</style>
<script src="/auth.js" defer></script>
</head>
<body data-page="${page}">
<main>
${body}
</main>
</body>
</html>`;
}

/**
 * Keep only the parameters Better Auth signed. Our own page parameters, if we
 * ever add any, must not change the signature.
 *
 * The signed set is `sig`, `ba_param` and every name `ba_param` lists - which
 * is how `exp` and the other authorize parameters travel with the redirect.
 */
export function signedQueryFrom(url: URL): string {
  const params = url.searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
}

export function signInPage(oauthQuery: string): Response {
  return htmlResponse(
    layout(
      "sign-in",
      "Sign in",
      `<h1>Stockroom notes</h1>
<p class="muted">Sign in to let the app you started from read and write your notes.</p>
<form id="sign-in-form" data-oauth-query="${e(oauthQuery)}">
  <label for="name">Your name</label>
  <input id="name" name="name" autocomplete="name" maxlength="80" placeholder="Only used when you create an account">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" maxlength="128">
  <p id="status" role="status" aria-live="polite"></p>
  <div class="actions">
    <button type="submit" data-primary>Sign in</button>
    <button type="button" id="create-account">Create account</button>
  </div>
  <p class="muted" style="margin-top:16px;margin-bottom:8px;">Work for a company that uses SSO?</p>
  <div class="actions" style="margin-top:0;">
    <button type="button" id="sso-sign-in">Sign in with your company (SSO)</button>
  </div>
</form>`,
    ),
  );
}

export type ConsentDetails = {
  oauthQuery: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scopes: readonly string[];
};

export function consentPage(details: ConsentDetails): Response {
  const { oauthQuery, clientId, clientName, redirectUri, scopes } = details;

  return htmlResponse(
    layout(
      "consent",
      "Approve access",
      `<h1>Approve access</h1>
<p><strong>${e(clientName)}</strong> wants to use Stockroom notes as you.</p>
<p class="muted">Started from <code>${e(hostOf(clientId))}</code>. The response will be sent to <code>${e(hostOf(redirectUri))}</code>. Only continue if you started this from an app you trust.</p>
<p class="muted">It is asking for:</p>
<ul>${scopes.map((scope) => `<li><code>${e(scope)}</code></li>`).join("")}</ul>
<form id="consent-form" data-oauth-query="${e(oauthQuery)}">
  <p id="status" role="status" aria-live="polite"></p>
  <div class="actions">
    <button type="submit" data-primary>Allow</button>
    <button type="button" id="deny">Deny</button>
  </div>
</form>`,
    ),
  );
}

export function errorPage(message: string): Response {
  return htmlResponse(
    layout(
      "error",
      "Cannot continue",
      `<h1>Cannot continue</h1>
<p>${e(message)}</p>
<p class="muted">Return to Claude or ChatGPT and connect the server again.</p>`,
    ),
    400,
  );
}

/** Only the origin of a URL, so a long client id stays readable. */
export function hostOf(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host : value;
  } catch {
    return value;
  }
}

/**
 * The script both pages share. It posts to Better Auth's own endpoints and
 * follows the `url` Better Auth returns, which is either the client's callback
 * (with the authorization code) or the next step, consent.
 */
export const AUTH_SCRIPT = `
const status = document.getElementById("status");

function setStatus(message, isError) {
  if (!status) return;
  status.textContent = message;
  if (isError) status.setAttribute("data-error", "");
  else status.removeAttribute("data-error");
}

async function post(endpoint, body) {
  const response = await fetch(endpoint, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      (data && (data.message || (data.error && data.error.message))) ||
      "That did not work. Check the details and try again.";
    throw new Error(message);
  }
  return data;
}

function follow(data) {
  if (data && data.redirect && data.url) {
    window.location.assign(data.url);
    return true;
  }
  return false;
}

const page = document.body.dataset.page;

if (page === "sign-in") {
  const form = document.getElementById("sign-in-form");
  const oauthQuery = form.dataset.oauthQuery || "";

  async function submit(endpoint, needsName) {
    const name = document.getElementById("name").value.trim();
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    if (needsName && !name) {
      setStatus("Tell us your name so we can name your company.", true);
      document.getElementById("name").focus();
      return;
    }
    if (!password) {
      setStatus("Enter your password, or use company SSO below.", true);
      document.getElementById("password").focus();
      return;
    }
    const body = { email, password };
    if (oauthQuery) body.oauth_query = oauthQuery;
    if (needsName) body.name = name;

    for (const button of form.querySelectorAll("button")) button.disabled = true;
    setStatus("Working...", false);
    try {
      const data = await post(endpoint, body);
      if (!oauthQuery) {
        form.hidden = true;
        setStatus("Signed in. You can close this tab and return to Claude or ChatGPT.", false);
        return;
      }
      if (!follow(data)) {
        throw new Error(
          "Sign-in worked but the authorization step did not continue. Try again from Claude or ChatGPT.",
        );
      }
    } catch (error) {
      setStatus(error.message, true);
      for (const button of form.querySelectorAll("button")) button.disabled = false;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit("/api/auth/sign-in/email", false);
  });

  document.getElementById("create-account").addEventListener("click", () => {
    document.getElementById("password").autocomplete = "new-password";
    submit("/api/auth/sign-up/email", true);
  });

  document.getElementById("sso-sign-in").addEventListener("click", async () => {
    const email = document.getElementById("email").value.trim();
    if (!email) {
      setStatus("Enter your work email so we can find your company's sign-in.", true);
      document.getElementById("email").focus();
      return;
    }

    // After SSO proves who the person is, resume the MCP OAuth flow so this
    // server mints its own token for the connector. The IdP's token is never
    // forwarded to Claude, ChatGPT or the MCP server.
    const callbackURL = oauthQuery
      ? "/api/auth/oauth2/authorize?" + oauthQuery
      : "/sign-in";
    const errorCallbackURL = oauthQuery ? "/sign-in?" + oauthQuery : "/sign-in";

    for (const button of form.querySelectorAll("button")) button.disabled = true;
    setStatus("Sending you to your company sign-in...", false);
    try {
      const data = await post("/api/auth/sign-in/sso", {
        email,
        callbackURL,
        errorCallbackURL,
      });
      if (!follow(data)) {
        throw new Error("Could not start company sign-in. Check the email domain and try again.");
      }
    } catch (error) {
      setStatus(error.message, true);
      for (const button of form.querySelectorAll("button")) button.disabled = false;
    }
  });
}

if (page === "consent") {
  const form = document.getElementById("consent-form");
  const oauthQuery = form.dataset.oauthQuery || "";

  async function decide(accept) {
    for (const button of form.querySelectorAll("button")) button.disabled = true;
    setStatus(accept ? "Allowing..." : "Denying...", false);
    try {
      const data = await post("/api/auth/oauth2/consent", { accept, oauth_query: oauthQuery });
      if (!follow(data)) {
        throw new Error("The approval step did not return a redirect. Try again from Claude or ChatGPT.");
      }
    } catch (error) {
      setStatus(error.message, true);
      for (const button of form.querySelectorAll("button")) button.disabled = false;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    decide(true);
  });
  document.getElementById("deny").addEventListener("click", () => decide(false));
}
`;

export function scriptResponse(): Response {
  return new Response(AUTH_SCRIPT, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      // The script is part of the deployment: cache it briefly, no longer.
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The page holds a password field; keep it out of caches and frames.
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
