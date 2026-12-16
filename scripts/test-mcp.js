// Uji endpoint MCP remote dan pembatasan token, tanpa menulis data.
// Token dibuat dengan kunci uji lokal (bukan kunci Supabase), jadi tidak butuh login sungguhan.
// Pakai: TEST_USER_ID=6 node scripts/test-mcp.js
console.log = console.error; // dotenv mencetak ke stdout
const express = require("express");
const { createServer } = require("node:http");
const { readOnly, prisma } = require("../src/modules/mcp/db");
const supabaseToken = require("../src/shared/auth/supabaseToken");
const { getSpendingSummary } = require("../src/modules/mcp/spending");

let failures = 0;
const check = (label, ok, detail = "") => {
  process.stderr.write(`${ok ? "LULUS" : "GAGAL"}  ${label}${detail ? `  → ${detail}` : ""}\n`);
  if (!ok) failures++;
};

async function main() {
  const jose = await import("jose");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");

  const userId = Number(process.env.TEST_USER_ID || 6);
  const user = await readOnly((tx) => tx.user.findUnique({ where: { id: userId }, select: { auth_id: true } }));
  if (!user?.auth_id) throw new Error(`user ${userId} tidak punya auth_id`);

  // Kunci uji ES256 (sama algoritmanya dengan Supabase project ini)
  const { publicKey, privateKey } = await jose.generateKeyPair("ES256");
  const issuer = supabaseToken.supabaseIssuer();
  const sign = (claims, { iss = issuer, aud = "authenticated", exp = "5m" } = {}) =>
    new jose.SignJWT({ role: "authenticated", ...claims })
      .setProtectedHeader({ alg: "ES256" })
      .setIssuer(iss)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(privateKey);
  const verifyLocal = async (token, { strict = false } = {}) =>
    (await jose.jwtVerify(token, publicKey, strict ? { issuer, audience: "authenticated" } : {})).payload;

  const oauthToken = await sign({ sub: user.auth_id, client_id: "test-claude-client" });
  const sessionToken = await sign({ sub: user.auth_id, session_id: "abc" });
  const strangerToken = await sign({ sub: "00000000-0000-0000-0000-000000000000", client_id: "test-claude-client" });
  const wrongIssuerToken = await sign({ sub: user.auth_id, client_id: "x" }, { iss: "https://evil.example/auth/v1" });

  // Ganti verifikasi JWKS dengan kunci uji SEBELUM middleware dan router dimuat
  supabaseToken.verifySupabaseToken = verifyLocal;
  const { createMcpRouter } = require("../src/modules/mcp/mcpRoutes");
  const authMiddleware = require("../src/shared/middlewares/authMiddleware");

  const app = express();
  app.use(express.json());
  app.use(createMcpRouter({ verify: (t) => verifyLocal(t, { strict: true }) }));
  app.get("/api/probe", authMiddleware, (req, res) => res.json({ ok: true, id: req.user.id }));
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (headers = {}) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  // 1. Metadata OAuth
  const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
  check("metadata menunjuk Supabase Auth", meta.authorization_servers?.[0] === issuer, meta.authorization_servers?.[0]);
  check("metadata resource = /mcp", meta.resource === `${base}/mcp`, meta.resource);

  // 2. Penolakan
  let res = await post();
  const www = res.headers.get("www-authenticate") || "";
  check("tanpa token → 401 + WWW-Authenticate", res.status === 401 && www.includes(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`), www);
  res = await post({ Authorization: "Bearer bukan.token.valid" });
  check("token rusak → 401 invalid_token", res.status === 401 && (res.headers.get("www-authenticate") || "").includes("invalid_token"));
  res = await post({ Authorization: `Bearer ${sessionToken}` });
  check("token sesi aplikasi ditolak di /mcp", res.status === 401);
  res = await post({ Authorization: `Bearer ${wrongIssuerToken}` });
  check("token dari issuer lain ditolak", res.status === 401);
  res = await post({ Authorization: `Bearer ${strangerToken}` });
  check("token user yang tidak terdaftar → 403", res.status === 403);
  res = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer ${oauthToken}` } });
  check("GET /mcp → 405 (stateless)", res.status === 405);

  // 3. Pembatasan API lama
  res = await fetch(`${base}/api/probe`, { headers: { Authorization: `Bearer ${oauthToken}` } });
  check("token OAuth ditolak API aplikasi (403)", res.status === 403, (await res.json()).message);
  res = await fetch(`${base}/api/probe`, { headers: { Authorization: `Bearer ${sessionToken}` } });
  const probe = await res.json();
  check("token sesi aplikasi tetap diterima API aplikasi", res.status === 200 && probe.id === userId, JSON.stringify(probe));

  // 4. Klien MCP sungguhan lewat HTTP dengan token OAuth
  const client = new Client({ name: "fintrack-test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${oauthToken}` } } }),
  );
  const { tools } = await client.listTools();
  check("4 tool tersedia", tools.length === 4, tools.map((t) => t.name).join(", "));

  const expected = await getSpendingSummary(userId, { period: "this_month" });
  const summary = JSON.parse((await client.callTool({ name: "get_spending_summary", arguments: { period: "this_month" } })).content[0].text);
  check("ringkasan lewat HTTP = hitungan langsung", summary.total === expected.total, summary.total_rp);

  const cmp = await client.callTool({ name: "compare_periods", arguments: {} });
  check("compare_periods berjalan", !cmp.isError, JSON.parse(cmp.content[0].text).perubahan_persen);

  const list = await client.callTool({ name: "list_transactions", arguments: { limit: 2 } });
  check("list_transactions berjalan", !list.isError && JSON.parse(list.content[0].text).ditampilkan <= 2);

  const before = await readOnly((tx) => tx.pengeluaran.count({ where: { user_id: userId } }));
  const bad = await client.callTool({ name: "add_expense", arguments: { jumlah: 1000, kategori: "kategori-yang-tidak-ada" } });
  const after = await readOnly((tx) => tx.pengeluaran.count({ where: { user_id: userId } }));
  check("add_expense lewat HTTP: validasi jalan, tidak ada data tertulis", bad.isError && before === after, `${before} → ${after}`);

  await client.close();
  server.close();
}

main()
  .catch((error) => {
    console.error(error);
    failures++;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(failures ? 1 : 0);
  });
