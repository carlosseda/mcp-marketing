/**
 * Mints the Google refresh token that the Ads and Business Profile connectors
 * need, over a local loopback redirect.
 *
 *   npm run oauth -- ads
 *   npm run oauth -- business
 *   npm run oauth -- ads --write
 *
 * The client ID and secret are read from the matching .env variables. `--write`
 * stores the refresh token straight into .env instead of printing it, which is
 * the safer option: a token printed to a terminal stays in its scrollback.
 *
 * The OAuth client must be a **Desktop app** client, or a Web client with
 * `http://127.0.0.1:<port>/oauth2callback` registered as an authorized redirect
 * URI. `--port` changes the port when 8787 is taken.
 *
 * A refresh token is only issued the first time an account approves a client,
 * so the consent screen is always forced here: without `prompt=consent` a
 * second run returns an access token and no refresh token at all.
 */
import "dotenv/config";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { google } from "googleapis";

type Target = {
  scopes: string[];
  clientIdVariable: string;
  clientSecretVariable: string;
  refreshTokenVariable: string;
  notes: string;
};

const identityScope = "https://www.googleapis.com/auth/userinfo.email";

const targets: Record<string, Target> = {
  ads: {
    scopes: ["https://www.googleapis.com/auth/adwords"],
    clientIdVariable: "GOOGLE_ADS_OAUTH_CLIENT_ID",
    clientSecretVariable: "GOOGLE_ADS_OAUTH_CLIENT_SECRET",
    refreshTokenVariable: "GOOGLE_ADS_REFRESH_TOKEN",
    notes: "Sign in with the Google account that can open Google Ads customer GOOGLE_ADS_CUSTOMER_ID.",
  },
  business: {
    scopes: ["https://www.googleapis.com/auth/business.manage"],
    clientIdVariable: "GOOGLE_BUSINESS_OAUTH_CLIENT_ID",
    clientSecretVariable: "GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET",
    refreshTokenVariable: "GOOGLE_BUSINESS_REFRESH_TOKEN",
    notes: "Google grants no narrower scope for these reads; the MCP compensates by registering read tools only.",
  },
};

function parseOptions(argv: readonly string[]): { target: string; port: number; write: boolean } {
  const positional = argv.filter((argument) => !argument.startsWith("--"));
  const flags = argv.filter((argument) => argument.startsWith("--"));
  const portFlag = flags.find((flag) => flag.startsWith("--port="));
  return {
    target: positional[0] ?? "",
    port: portFlag ? Number(portFlag.slice("--port=".length)) : 8787,
    write: flags.includes("--write"),
  };
}

/** Replaces the variable in place, or appends it when the key is absent. */
function writeEnvironmentValue(name: string, value: string): void {
  const file = ".env";
  const current = readFileSync(file, "utf8");
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  const next = pattern.test(current)
    ? current.replace(pattern, line)
    : `${current}${current.endsWith("\n") ? "" : "\n"}${line}\n`;
  writeFileSync(file, next);
}

async function authorizationCode(port: number, expectedState: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname !== "/oauth2callback") {
        response.writeHead(404).end("Not found");
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      if (error || !code) {
        response.end(`Authorization failed: ${error ?? "no code returned"}`);
        server.close();
        reject(new Error(`Authorization failed: ${error ?? "no code returned"}`));
        return;
      }
      if (state !== expectedState) {
        response.end("State mismatch; this response did not come from the request this script started.");
        server.close();
        reject(new Error("OAuth state mismatch"));
        return;
      }
      response.end("Authorization complete. Close this tab and return to the terminal.");
      server.close();
      resolve(code);
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1");
  });
}

async function main(): Promise<number> {
  const { target, port, write } = parseOptions(process.argv.slice(2));
  const selected = targets[target];
  if (!selected) {
    process.stderr.write(`Usage: npm run oauth -- <${Object.keys(targets).join("|")}> [--write] [--port=8787]\n`);
    return 2;
  }

  const ownClientId = process.env[selected.clientIdVariable];
  const ownClientSecret = process.env[selected.clientSecretVariable];
  const adsFallback = target === "business" && !ownClientId && !ownClientSecret;
  const clientId = adsFallback ? process.env.GOOGLE_ADS_OAUTH_CLIENT_ID : ownClientId;
  const clientSecret = adsFallback ? process.env.GOOGLE_ADS_OAUTH_CLIENT_SECRET : ownClientSecret;
  if (!clientId || !clientSecret) {
    process.stderr.write(`Set ${selected.clientIdVariable} and ${selected.clientSecretVariable} in .env first.\n`);
    return 2;
  }

  const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  const expectedEmail = process.env.GOOGLE_OAUTH_EXPECTED_EMAIL?.trim().toLowerCase();
  if (!expectedEmail) {
    process.stderr.write("Set GOOGLE_OAUTH_EXPECTED_EMAIL before authorizing a Google account.\n");
    return 2;
  }
  const state = randomBytes(16).toString("hex");
  const url = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent select_account",
    login_hint: expectedEmail,
    scope: [...selected.scopes, identityScope],
    state,
  });

  process.stdout.write(`${selected.notes}\nExpected Google identity: ${expectedEmail}\n\nOpen this URL and approve access:\n\n${url}\n\nWaiting for the redirect on ${redirectUri} ...\n`);
  const code = await authorizationCode(port, state);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);
  const oauth2 = google.oauth2({ version: "v2", auth: client });
  const identity = await oauth2.userinfo.get();
  const authorizedEmail = identity.data.email?.trim().toLowerCase();
  if (!authorizedEmail) {
    process.stderr.write("Google returned no email identity; the credential was not stored.\n");
    return 1;
  }
  if (authorizedEmail !== expectedEmail) {
    process.stderr.write(`Refusing to store a credential for ${authorizedEmail}; expected ${expectedEmail}.\n`);
    return 1;
  }
  if (!tokens.refresh_token) {
    process.stderr.write("Google returned no refresh token. Revoke the client's access at https://myaccount.google.com/permissions and run this again.\n");
    return 1;
  }

  if (write) {
    if (adsFallback) {
      writeEnvironmentValue(selected.clientIdVariable, clientId);
      writeEnvironmentValue(selected.clientSecretVariable, clientSecret);
    }
    writeEnvironmentValue(selected.refreshTokenVariable, tokens.refresh_token);
    process.stdout.write(`\nVerified ${authorizedEmail} and stored ${selected.refreshTokenVariable} in .env. Restart the server to pick it up.\n`);
    return 0;
  }
  if (adsFallback) {
    process.stdout.write(`\nThe Business Profile connector also needs ${selected.clientIdVariable} and ${selected.clientSecretVariable}; run with --write to copy them from the Ads client.\n`);
  }
  process.stdout.write(`\nAdd this to .env (it is a long-lived credential; keep it out of git and out of chat):\n\n${selected.refreshTokenVariable}=${tokens.refresh_token}\n`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
