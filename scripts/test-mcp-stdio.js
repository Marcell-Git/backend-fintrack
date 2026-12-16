// Uji server MCP lokal (stdio) dan jalur simpan add_expense tanpa meninggalkan data (rollback).
// Pakai: FINTRACK_USER_ID=6 node scripts/test-mcp-stdio.js
console.log = console.error;
const path = require("node:path");
const { prisma, readOnly } = require("../src/modules/mcp/db");
const { addExpense } = require("../src/modules/mcp/expense");
const { nowInJakarta, addDays } = require("../src/modules/mcp/lib/date");

let failures = 0;
const check = (label, ok, detail = "") => {
  process.stderr.write(`${ok ? "LULUS" : "GAGAL"}  ${label}${detail ? `  → ${detail}` : ""}\n`);
  if (!ok) failures++;
};

async function main() {
  const userId = Number(process.env.FINTRACK_USER_ID);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const count = () => readOnly((tx) => tx.pengeluaran.count({ where: { user_id: userId } }));
  const before = await count();
  const { today } = nowInJakarta();

  // Jalankan dari folder lain (seperti Claude Desktop) untuk memastikan .env tetap terbaca
  const client = new Client({ name: "fintrack-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(__dirname, "../src/modules/mcp/stdio.js")],
      env: { PATH: process.env.PATH, FINTRACK_USER_ID: String(userId) },
      cwd: "/",
      stderr: "ignore",
    }),
  );
  const { tools } = await client.listTools();
  check("stdio: 4 tool", tools.length === 4, tools.map((t) => t.name).join(", "));
  const res = await client.callTool({ name: "get_spending_summary", arguments: {} });
  check("stdio: ringkasan bulan ini", !res.isError, JSON.parse(res.content[0].text).total_rp);
  const bad = await client.callTool({ name: "add_expense", arguments: { jumlah: 1000, kategori: "makanan", tanggal: addDays(today, 1) } });
  check("stdio: add_expense menolak tanggal besok", bad.isError === true);
  await client.close();

  // Jalur simpan, dobel, allow_duplicate dalam satu transaksi yang dibatalkan
  class Rollback extends Error {}
  let r;
  try {
    await prisma.$transaction(async (tx) => {
      const input = { jumlah: 12345, kategori: "MAKANAN", deskripsi: "  uji mcp (rollback)  " };
      r = {
        first: await addExpense(userId, input, { tx }),
        second: await addExpense(userId, input, { tx }),
        third: await addExpense(userId, { ...input, allow_duplicate: true }, { tx }),
      };
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  check("simpan berhasil", r.first.status === "tersimpan" && r.first.kategori === "makanan" && r.first.tanggal === today, `${r.first.jumlah_rp} "${r.first.deskripsi}"`);
  check("panggilan kembar ditahan", r.second.status === "tidak_disimpan_kemungkinan_dobel");
  check("allow_duplicate tetap menyimpan", r.third.status === "tersimpan");
  check("tidak ada data tersisa", (await count()) === before, `${before} baris`);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(failures ? 1 : 0);
  });
