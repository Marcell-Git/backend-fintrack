// Endpoint MCP remote (Streamable HTTP, stateless) + metadata OAuth untuk Claude.
//
// Alur login (spesifikasi otorisasi MCP):
// 1. Claude memanggil POST /mcp tanpa token → 401 + WWW-Authenticate yang menunjuk metadata di bawah.
// 2. Metadata menyebut Supabase Auth sebagai authorization server; Claude mendaftar (dynamic client
//    registration), lalu user login dan menyetujui di halaman /oauth/consent milik frontend.
// 3. Claude memanggil /mcp dengan token OAuth; user ditentukan dari klaim sub (auth_id), bukan parameter tool.
const express = require("express");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const prisma = require("../../config/database");
const { verifySupabaseToken, isOAuthClientToken, supabaseIssuer } = require("../../shared/auth/supabaseToken");
const { createMcpServer } = require("./tools");

const MCP_PATH = "/mcp";
const METADATA_PATH = "/.well-known/oauth-protected-resource";

// URL publik backend. Di Vercel diambil dari header proxy; bisa dikunci lewat MCP_PUBLIC_URL.
function publicBaseUrl(req) {
  if (process.env.MCP_PUBLIC_URL) return process.env.MCP_PUBLIC_URL.replace(/\/+$/, "");
  const proto = (req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = (req.headers["x-forwarded-host"] || req.get("host")).split(",")[0].trim();
  return `${proto}://${host}`;
}

const jsonRpcError = (res, status, message) =>
  res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });

function unauthorized(req, res, { error, description } = {}) {
  const parts = [`resource_metadata="${publicBaseUrl(req)}${METADATA_PATH}${MCP_PATH}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description}"`);
  res.set("WWW-Authenticate", `Bearer ${parts.join(", ")}`);
  res.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  return jsonRpcError(res, 401, description || "Butuh login FinTrack (OAuth).");
}

/**
 * @param {object} [deps] untuk tes: verify(token) → payload, findUser(authId) → { id } | null
 */
function createMcpRouter(deps = {}) {
  const verify = deps.verify || ((token) => verifySupabaseToken(token, { strict: true }));
  const findUser = deps.findUser || ((authId) => prisma.user.findUnique({ where: { auth_id: authId }, select: { id: true } }));
  const router = express.Router();

  // RFC 9728: Protected Resource Metadata (di root dan di path resource)
  const metadata = (req, res) => {
    res.set("Cache-Control", "public, max-age=300");
    res.json({
      resource: `${publicBaseUrl(req)}${MCP_PATH}`,
      authorization_servers: [supabaseIssuer()],
      bearer_methods_supported: ["header"],
      resource_name: "FinTrack",
    });
  };
  router.get(METADATA_PATH, metadata);
  router.get(`${METADATA_PATH}${MCP_PATH}`, metadata);

  const authenticate = async (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return unauthorized(req, res);

    let payload;
    try {
      payload = await verify(token);
    } catch {
      return unauthorized(req, res, { error: "invalid_token", description: "Token tidak valid atau kedaluwarsa." });
    }
    // Token sesi aplikasi web tidak boleh dipakai di sini; hanya token OAuth yang disetujui user.
    if (!isOAuthClientToken(payload)) {
      return unauthorized(req, res, { error: "invalid_token", description: "Hanya token OAuth yang diterima di endpoint ini." });
    }

    try {
      const user = await findUser(payload.sub);
      if (!user) return jsonRpcError(res, 403, "Akun ini belum terdaftar di FinTrack. Buka aplikasi FinTrack sekali dulu.");
      req.mcpUserId = user.id;
      next();
    } catch (error) {
      console.error("[fintrack-mcp] auth", error);
      return jsonRpcError(res, 503, "Layanan sedang bermasalah. Coba lagi sebentar lagi.");
    }
  };

  router.post(MCP_PATH, authenticate, async (req, res) => {
    // Stateless: server dan transport baru untuk setiap request (cocok untuk serverless)
    const server = createMcpServer(req.mcpUserId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("[fintrack-mcp] request", error);
      if (!res.headersSent) jsonRpcError(res, 500, "Terjadi kesalahan di server.");
    }
  });

  // Mode stateless tidak memakai stream GET maupun penutupan sesi
  router.get(MCP_PATH, (req, res) => res.set("Allow", "POST").status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
  router.delete(MCP_PATH, (req, res) => res.set("Allow", "POST").status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));

  return router;
}

module.exports = { createMcpRouter, MCP_PATH, METADATA_PATH };
