// Definisi server MCP FinTrack: 3 tool baca + add_expense. Dipakai bersama oleh
// endpoint HTTP (/mcp, user dari token OAuth) dan server stdio lokal (user dari FINTRACK_USER_ID).
// userId selalu ditentukan oleh pemanggil server, tidak pernah dari parameter tool.
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { z } = require("zod");
const { getSpendingSummary, listTransactions, comparePeriods } = require("./spending");
const { addExpense, MAX_JUMLAH, MAX_DESKRIPSI } = require("./expense");

const PERIOD_HELP =
  "Periode dalam zona Asia/Jakarta: today, yesterday, this_month, last_month, this_year, last_year, " +
  "YYYY (mis. 2026), YYYY-MM (mis. 2026-11), YYYY-MM-DD, atau rentang YYYY-MM-DD..YYYY-MM-DD.";

const readOnlyHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function createMcpServer(userId) {
  if (!Number.isInteger(userId) || userId <= 0) throw new Error("userId tidak valid");

  const server = new McpServer({ name: "fintrack", version: "0.2.0" });

  // Bungkus hasil jadi teks JSON; error dikembalikan sebagai isError supaya Claude bisa membacanya.
  const run = (fn) => async (args) => {
    try {
      const result = await fn(userId, args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      console.error("[fintrack-mcp]", error.message);
      return { isError: true, content: [{ type: "text", text: `Gagal: ${error.message}` }] };
    }
  };

  server.registerTool(
    "get_spending_summary",
    {
      title: "Ringkasan pengeluaran",
      description:
        "Total pengeluaran FinTrack untuk satu periode: total, jumlah transaksi, rata-rata per hari, " +
        "dan rincian per kategori (dengan persentase). Untuk periode tahunan juga ada total per bulan. Nilai dalam Rupiah.",
      inputSchema: { period: z.string().default("this_month").describe(PERIOD_HELP) },
      annotations: readOnlyHints,
    },
    run(getSpendingSummary),
  );

  server.registerTool(
    "list_transactions",
    {
      title: "Daftar transaksi",
      description:
        "Daftar transaksi pengeluaran FinTrack, terbaru dulu. Bisa difilter per kategori (nama persis) " +
        "dan kata kunci di deskripsi. Juga mengembalikan total semua transaksi yang cocok, bukan hanya yang ditampilkan.",
      inputSchema: {
        period: z.string().default("this_month").describe(PERIOD_HELP),
        kategori: z.string().optional().describe("Nama kategori, mis. makanan. Tidak membedakan huruf besar/kecil."),
        search: z.string().optional().describe("Kata kunci yang dicari di deskripsi atau nama kategori."),
        limit: z.number().int().min(1).max(200).default(50).describe("Jumlah transaksi yang ditampilkan (1–200)."),
      },
      annotations: readOnlyHints,
    },
    run(listTransactions),
  );

  server.registerTool(
    "compare_periods",
    {
      title: "Bandingkan dua periode",
      description:
        "Membandingkan total pengeluaran dua periode beserta selisih per kategori. Jika periode_a adalah bulan berjalan " +
        "dan periode_b sebuah bulan, periode_b dipotong sampai tanggal yang sama (seperti dashboard FinTrack), " +
        "kecuali same_day_cutoff=false.",
      inputSchema: {
        period_a: z.string().default("this_month").describe(PERIOD_HELP),
        period_b: z.string().default("last_month").describe(PERIOD_HELP),
        same_day_cutoff: z
          .boolean()
          .default(true)
          .describe("Potong bulan pembanding sampai tanggal yang sama bila periode_a adalah bulan berjalan."),
      },
      annotations: readOnlyHints,
    },
    run(comparePeriods),
  );

  server.registerTool(
    "add_expense",
    {
      title: "Catat pengeluaran",
      description:
        "Mencatat SATU pengeluaran baru di FinTrack (menulis ke database). Kategori harus salah satu kategori yang " +
        "sudah ada milik pengguna; kalau ragu, tanyakan dulu atau lihat kategori lewat get_spending_summary. " +
        "Panggil sekali per transaksi dan jangan ulangi panggilan yang sudah berhasil. Hasilnya menyertakan id catatan " +
        "dan total bulan itu setelah dicatat. Untuk menghapus atau mengubah catatan, arahkan pengguna ke aplikasi.",
      inputSchema: {
        jumlah: z.number().int().positive().max(MAX_JUMLAH).describe("Jumlah dalam Rupiah, bilangan bulat. Mis. 25 ribu = 25000."),
        kategori: z.string().min(1).describe("Nama kategori yang sudah ada, mis. makanan. Tidak membedakan huruf besar/kecil."),
        deskripsi: z.string().max(MAX_DESKRIPSI).optional().describe("Keterangan singkat, mis. nasi padang."),
        tanggal: z
          .string()
          .optional()
          .describe("YYYY-MM-DD, zona Asia/Jakarta. Kosongkan untuk hari ini. Tidak boleh tanggal yang belum lewat."),
        allow_duplicate: z
          .boolean()
          .default(false)
          .describe("Isi true hanya jika pengguna menegaskan ini transaksi kedua yang sama persis."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    run((uid, args) => addExpense(uid, args)),
  );

  return server;
}

module.exports = { createMcpServer };
