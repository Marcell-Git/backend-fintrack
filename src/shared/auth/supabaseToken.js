// Verifikasi access token Supabase (JWT) lewat JWKS, dipakai bersama oleh API aplikasi dan endpoint MCP.
//
// Ada dua jenis token yang ditandatangani kunci yang sama:
// - token sesi aplikasi (login web FinTrack)      → tanpa klaim client_id
// - token OAuth untuk aplikasi pihak ketiga (Claude) → membawa klaim client_id
// API aplikasi hanya menerima token sesi; endpoint /mcp hanya menerima token OAuth.
const config = require("../../config/env");

let jose = null;
const getJose = async () => {
  if (!jose) jose = await import("jose");
  return jose;
};

let jwks = null;
const getJwks = async () => {
  if (!jwks) {
    const { createRemoteJWKSet } = await getJose();
    jwks = createRemoteJWKSet(new URL(config.supabase.jwksUrl));
  }
  return jwks;
};

const supabaseIssuer = () => (config.supabase.url ? `${config.supabase.url.replace(/\/+$/, "")}/auth/v1` : undefined);

/**
 * Verifikasi tanda tangan dan masa berlaku. Melempar error kalau token tidak valid.
 * @param {string} token
 * @param {{ strict?: boolean }} [opts] strict: cek juga issuer project ini dan audience "authenticated"
 */
async function verifySupabaseToken(token, { strict = false } = {}) {
  const { jwtVerify } = await getJose();
  const options = strict ? { issuer: supabaseIssuer(), audience: "authenticated" } : {};
  const { payload } = await jwtVerify(token, await getJwks(), options);
  return payload;
}

// Token OAuth yang diterbitkan Supabase OAuth 2.1 Server untuk aplikasi lain selalu membawa client_id.
const isOAuthClientToken = (payload) => typeof payload?.client_id === "string" && payload.client_id.length > 0;

module.exports = { verifySupabaseToken, isOAuthClientToken, supabaseIssuer };
