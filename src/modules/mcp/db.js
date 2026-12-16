// Pengaman baca untuk tool MCP: query dijalankan di dalam transaksi READ ONLY, jadi Postgres
// menolak INSERT/UPDATE/DELETE. Opsi read-only di level koneksi diabaikan pooler Supabase,
// karena itu dipasang per transaksi. Prisma client sama dengan yang dipakai backend.
const prisma = require("../../config/database");

function readOnly(fn) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    return fn(tx);
  });
}

module.exports = { prisma, readOnly };
