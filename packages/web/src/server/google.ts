import { createHash } from "node:crypto";
import { randomToken } from "./sessions.js";
import type { Profile } from "./users.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export interface GoogleClient {
  enabled: boolean;
  /** Build the Google URL to send the user to. */
  authorizationUrl(state: string, codeVerifier: string): string;
  /** Exchange the code for tokens and return the verified profile. Throws on any problem. */
  exchange(code: string, codeVerifier: string): Promise<Profile>;
}

export const newCodeVerifier = (): string => randomToken(32);
const challengeFor = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

interface IdClaims {
  iss?: string;
  aud?: string;
  exp?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

/**
 * Google sign-in with the authorization-code flow and PKCE.
 * The ID token comes straight from Google's token endpoint over TLS, so its claims are checked
 * (issuer, audience, expiry, verified email) rather than re-verifying a signature.
 */
export function createGoogleClient(
  opts: { clientId: string; clientSecret: string; redirectUri: string },
  fetchFn: typeof fetch = fetch,
): GoogleClient {
  return {
    enabled: Boolean(opts.clientId && opts.clientSecret),

    authorizationUrl(state, codeVerifier) {
      const url = new URL(AUTH_URL);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", opts.clientId);
      url.searchParams.set("redirect_uri", opts.redirectUri);
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", challengeFor(codeVerifier));
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },

    async exchange(code, codeVerifier) {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: opts.redirectUri,
        code_verifier: codeVerifier,
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
      });
      const res = await fetchFn(TOKEN_URL, { method: "POST", body, headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`token_exchange_failed:${res.status}`);
      const tokens = (await res.json()) as { id_token?: string };
      if (!tokens.id_token) throw new Error("missing_id_token");

      const payload = tokens.id_token.split(".")[1];
      if (!payload) throw new Error("malformed_id_token");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as IdClaims;

      if (!claims.iss || !ISSUERS.includes(claims.iss)) throw new Error("bad_issuer");
      if (claims.aud !== opts.clientId) throw new Error("bad_audience");
      if (!claims.exp || claims.exp * 1000 <= Date.now()) throw new Error("expired_id_token");
      if (!claims.sub || !claims.email) throw new Error("missing_claims");
      if (claims.email_verified !== true) throw new Error("email_not_verified");

      return {
        provider: "google",
        subject: claims.sub,
        email: claims.email,
        name: claims.name ?? "",
        avatarUrl: claims.picture ?? null,
      };
    },
  };
}
