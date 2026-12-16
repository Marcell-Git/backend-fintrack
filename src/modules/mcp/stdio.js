#!/usr/bin/env node
// Server MCP FinTrack versi lokal (stdio) untuk Claude Code / Claude Desktop di laptop.
// User ditentukan oleh FINTRACK_USER_ID (users.id), bukan token: jalankan hanya di mesin sendiri.
//
// stdout dipakai protokol MCP, jadi semua console.log (termasuk pesan dotenv) dialihkan ke stderr
// SEBELUM modul lain dimuat.
console.log = console.error;

const path = require("node:path");
const fs = require("node:fs");

// Claude Desktop menjalankan server dari folder lain; dotenv membaca .env dari cwd, jadi muat manual.
const envFile = process.env.FINTRACK_ENV_FILE || path.resolve(__dirname, "../../../.env");
if (!process.env.DATABASE_URL && fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { createMcpServer } = require("./tools");
const prisma = require("../../config/database");

async function main() {
  const userId = Number(process.env.FINTRACK_USER_ID);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error("FINTRACK_USER_ID belum diisi atau bukan angka. Isi dengan id dari tabel users.");
  }
  const server = createMcpServer(userId);
  await server.connect(new StdioServerTransport());
  console.error("[fintrack-mcp] siap (stdio): 3 tool baca + add_expense");

  const shutdown = async () => {
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
}

main().catch((error) => {
  console.error("[fintrack-mcp]", error);
  process.exit(1);
});
