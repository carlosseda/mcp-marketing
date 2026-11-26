import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AppConfig } from "../config/env.js";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function isValidBearerToken(candidate: string, expected: string): boolean {
  return timingSafeEqual(digest(candidate), digest(expected));
}

export type OAuthTokenVerifier = (token: string) => Promise<boolean>;

export function oauthProtectedResourceMetadata(config: AppConfig) {
  if (config.AUTH_MODE !== "oauth" || !config.MCP_OAUTH_AUDIENCE || !config.MCP_OAUTH_ISSUER) {
    return null;
  }
  return {
    resource: config.MCP_OAUTH_AUDIENCE,
    authorization_servers: [config.MCP_OAUTH_ISSUER],
    scopes_supported: [config.MCP_OAUTH_REQUIRED_SCOPE],
  };
}

export function oauthChallenge(config: AppConfig, error?: "invalid_token" | "insufficient_scope"): string {
  const url = new URL("/.well-known/oauth-protected-resource", config.MCP_OAUTH_AUDIENCE);
  const parts = [
    `resource_metadata="${url.href}"`,
    `scope="${config.MCP_OAUTH_REQUIRED_SCOPE}"`,
  ];
  if (error) {
    parts.push(`error="${error}"`);
    parts.push('error_description="The access token is invalid or lacks the required access"');
  }
  return `Bearer ${parts.join(", ")}`;
}

export function createOAuthAccessTokenVerifier(config: AppConfig, keyResolver?: JWTVerifyGetKey,
  reportRejection: (reason: string) => void = reason => {
    process.stderr.write(`${JSON.stringify({ type: "oauth_rejected", reason })}\n`);
  }): OAuthTokenVerifier {
  if (!config.MCP_OAUTH_ISSUER || !config.MCP_OAUTH_AUDIENCE || !config.MCP_OAUTH_ALLOWED_SUBJECTS?.length) {
    throw new Error("OAuth configuration is incomplete");
  }
  const issuer = config.MCP_OAUTH_ISSUER;
  const audience = config.MCP_OAUTH_AUDIENCE;
  const allowedSubjects = new Set(config.MCP_OAUTH_ALLOWED_SUBJECTS);
  const requiredScope = config.MCP_OAUTH_REQUIRED_SCOPE;
  const jwks = keyResolver ?? createRemoteJWKSet(new URL(".well-known/jwks.json", issuer), {
    timeoutDuration: 5_000,
  });

  return async (token: string): Promise<boolean> => {
    const reject = (reason: string) => { reportRejection(reason); return false; };
    if (token.length > 8192) return reject("token_too_large");
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ["RS256"],
        clockTolerance: "5 seconds",
      });
      const scopes = typeof payload.scope === "string" ? payload.scope.split(/\s+/) : [];
      if (!payload.sub || !allowedSubjects.has(payload.sub)) return reject("subject_not_allowed");
      if (!scopes.includes(requiredScope)) return reject("required_scope_missing");
      return true;
    } catch (error) {
      // Only static categories: never log tokens, claims or provider error text.
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const claim = error && typeof error === "object" && "claim" in error ? error.claim : undefined;
      if (code === "ERR_JWT_EXPIRED") return reject("token_expired");
      if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED") {
        if (claim === "aud") return reject("audience_mismatch");
        if (claim === "iss") return reject("issuer_mismatch");
        return reject("invalid_claim");
      }
      if (code === "ERR_JWKS_TIMEOUT" || code === "ERR_JWKS_NO_MATCHING_KEY") return reject("signing_key_unavailable");
      if (code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED") return reject("invalid_signature");
      if (token.split(".").length !== 3) return reject("token_not_signed_jwt");
      return reject("token_verification_failed");
    }
  };
}

export function createAuthMiddleware(config: AppConfig, oauthVerifier?: OAuthTokenVerifier) {
  const verifier = config.AUTH_MODE === "oauth"
    ? oauthVerifier ?? createOAuthAccessTokenVerifier(config)
    : undefined;

  return (request: Request, response: Response, next: NextFunction): void => {
    if (config.AUTH_MODE === "none") {
      next();
      return;
    }

    const authorization = request.header("authorization");
    const match = authorization?.match(/^Bearer\s+(\S+)$/i);
    const candidate = match?.[1];
    if (config.AUTH_MODE === "oauth") {
      if (!candidate) {
        response.status(401).set("WWW-Authenticate", oauthChallenge(config)).json({ error: "unauthorized" });
        return;
      }
      void verifier!(candidate).then((valid) => {
        if (valid) {
          next();
          return;
        }
        response.status(401).set("WWW-Authenticate", oauthChallenge(config, "invalid_token"))
          .json({ error: "unauthorized" });
      }).catch(() => {
        response.status(401).set("WWW-Authenticate", oauthChallenge(config, "invalid_token"))
          .json({ error: "unauthorized" });
      });
      return;
    }

    const expected = config.MCP_BEARER_TOKEN;
    if (!candidate || !expected || !isValidBearerToken(candidate, expected)) {
      response
        .status(401)
        .set("WWW-Authenticate", 'Bearer realm="mcp-marketing"')
        .json({ error: "unauthorized" });
      return;
    }

    next();
  };
}

