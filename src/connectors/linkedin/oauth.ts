import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { linkedInReadScopes } from "./linkedin-connector.js";

export function authorizationUrl(clientId: string, redirectUri: string, state: string, scopes: readonly string[] = linkedInReadScopes): string {
  const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.search = new URLSearchParams({ response_type: "code", client_id: clientId,
    redirect_uri: redirectUri, state, scope: scopes.join(" ") }).toString();
  return url.href;
}

export function validateCallback(url: URL, expectedState: string): string {
  if (!expectedState || url.searchParams.get("state") !== expectedState) throw new Error("LinkedIn OAuth state mismatch");
  if (url.searchParams.has("error")) throw new Error("LinkedIn authorization was denied; start OAuth again");
  const code = url.searchParams.get("code");
  if (!code) throw new Error("LinkedIn did not return an authorization code");
  return code;
}

export async function authorizeLinkedIn(options: {
  clientId: string; clientSecret: string; port: number; scopes?: readonly string[]; onReady: (url: string, redirectUri: string) => void;
}): Promise<{ token: string; expiresAt: string }> {
  const requestedScopes = options.scopes ?? linkedInReadScopes;
  const state = randomBytes(32).toString("hex");
  const redirectUri = "http://localhost:" + options.port + "/linkedin/callback";
  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      const url = new URL(request.url ?? "/", redirectUri);
      if (request.method !== "GET" || url.pathname !== "/linkedin/callback") {
        response.writeHead(404).end("Not found"); return;
      }
      try {
        const value = validateCallback(url, state);
        response.end("LinkedIn authorization received. Return to the terminal to confirm it was saved.");
        finish(); resolve(value);
      } catch {
        response.writeHead(400).end("Authorization failed. Return to the terminal and start again.");
        finish(); reject(new Error("LinkedIn callback denied, missing code or state mismatch; start OAuth again"));
      }
    });
    const timer = setTimeout(() => { finish(); reject(new Error("LinkedIn authorization timed out; start again")); }, 10 * 60_000);
    function finish() { clearTimeout(timer); server.close(); }
    server.on("error", () => { finish(); reject(new Error("Cannot open the local LinkedIn callback; check the port")); });
    server.listen(options.port, "localhost", () => options.onReady(authorizationUrl(options.clientId, redirectUri, state, requestedScopes), redirectUri));
  });
  let response: Response;
  try {
    response = await fetch("https://www.linkedin.com/oauth/v2/accessToken", { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri,
        client_id: options.clientId, client_secret: options.clientSecret }),
      signal: AbortSignal.timeout(30_000) });
  } catch { throw new Error("LinkedIn token exchange failed or timed out; authorize again"); }
  if (!response.ok) throw new Error("LinkedIn token exchange failed (" + response.status + "); check the app credentials and redirect URL");
  const payload = await response.json() as { access_token?: unknown; expires_in?: unknown; scope?: unknown };
  if (typeof payload.access_token !== "string" || !payload.access_token || typeof payload.expires_in !== "number" ||
      !Number.isFinite(payload.expires_in) || payload.expires_in <= 0) throw new Error("LinkedIn returned invalid token data");
  if (typeof payload.scope === "string") {
    const scopes = payload.scope.split(/[ ,]+/);
    if (requestedScopes.some(scope => !scopes.includes(scope))) throw new Error("LinkedIn did not grant the requested scopes");
  }
  return { token: payload.access_token, expiresAt: new Date(Date.now() + payload.expires_in * 1000).toISOString() };
}
