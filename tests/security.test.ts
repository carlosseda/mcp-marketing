import { describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { loadConfig } from "../src/config/env.js";
import { createOAuthAccessTokenVerifier, isValidBearerToken } from "../src/security/auth.js";

describe("bearer token validation", () => {
  it("accepts only an exact token", () => {
    const token = "a-very-long-random-test-token-value-123456";
    expect(isValidBearerToken(token, token)).toBe(true);
    expect(isValidBearerToken(`${token}x`, token)).toBe(false);
  });
});

describe("OAuth access token validation", () => {
  it("requires a valid RS256 signature, issuer, audience, subject and scope", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      AUTH_MODE: "oauth",
      MCP_OAUTH_ISSUER: "https://example.auth0.com/",
      MCP_OAUTH_AUDIENCE: "https://mcp.example.com",
      MCP_OAUTH_ALLOWED_SUBJECTS: "auth0|owner",
    });
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    const reasons: string[] = [];
    const resolver = createLocalJWKSet({ keys: [{ ...jwk, kid: "test-key", alg: "RS256", use: "sig" }] });
    const verify = createOAuthAccessTokenVerifier(config, resolver, reason => reasons.push(reason));
    const token = (claims: { issuer?: string; audience?: string; subject?: string; scope?: string; expires?: number } = {}) =>
      new SignJWT({ scope: claims.scope ?? "marketing:read" })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setIssuer(claims.issuer ?? "https://example.auth0.com/")
        .setAudience(claims.audience ?? "https://mcp.example.com")
        .setSubject(claims.subject ?? "auth0|owner")
        .setIssuedAt()
        .setExpirationTime(claims.expires ?? "1h")
        .sign(privateKey);

    expect(await verify(await token())).toBe(true);
    expect(await verify(await token({ issuer: "https://other.auth0.com/" }))).toBe(false);
    expect(await verify(await token({ audience: "https://other.example.com" }))).toBe(false);
    expect(await verify(await token({ subject: "auth0|stranger" }))).toBe(false);
    expect(await verify(await token({ scope: "profile" }))).toBe(false);
    expect(await verify(await token({ expires: Math.floor(Date.now() / 1000) - 60 }))).toBe(false);
    expect(await verify("not-a-jwt")).toBe(false);
    expect(reasons).toEqual(["issuer_mismatch", "audience_mismatch", "subject_not_allowed", "required_scope_missing", "token_expired", "token_not_signed_jwt"]);
    const writeReasons: string[] = [];
    const verifyWrite = createOAuthAccessTokenVerifier({ ...config, MCP_OAUTH_REQUIRED_SCOPE: "marketing:write" }, resolver, reason => writeReasons.push(reason));
    expect(await verifyWrite(await token({ scope: "marketing:read" }))).toBe(false);
    expect(await verifyWrite(await token({ scope: "marketing:read marketing:write" }))).toBe(true);
    expect(writeReasons).toEqual(["required_scope_missing"]);
  });
});

