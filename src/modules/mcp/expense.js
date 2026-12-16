// Tool tulis satu-satunya: mencatat pengeluaran baru untuk user pemanggil.
// Validasi meniru createPengeluaran (kategori harus milik user) dan form Catat di frontend
// (jumlah angka bulat, tanggal paling lambat hari ini WIB, deskripsi di-trim).
const prisma = require("../../config/database");
const { isValidDate, formatDate, sum } = require("./spending");
const { nowInJakarta } = require("./lib/date");
const { rupiah, categoryEmoji } = require("./lib/format");

// Pengaman salah ketik (mis. "25jt" padahal maksudnya "25rb"). Lebih dari ini catat lewat aplikasi.
const MAX_JUMLAH = 1_000_000_000;
const MAX_DESKRIPSI = 500;
// Catatan identik dalam rentang ini dianggap kemungkinan dobel (mis. Claude mengulang panggilan).
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

class Rollback extends Error {
  constructor(result) {
    super("rollback");
    this.result = result;
  }
}

/**
 * @param {number} userId users.id pemilik catatan
 * @param {object} input  jumlah, kategori, deskripsi?, tanggal?, allow_duplicate?
 * @param {object} [opts] rollback: true = jalankan semuanya lalu batalkan (untuk tes, tidak ada data tersimpan).
 *                        tx: pakai transaksi yang sudah ada (untuk tes yang menggabungkan beberapa panggilan).
 */
async function addExpense(userId, input, { rollback = false, tx: outerTx } = {}) {
  const { today } = nowInJakarta();

  const jumlah = Number(input.jumlah);
  if (!Number.isFinite(jumlah) || jumlah <= 0) throw new Error("Jumlah harus angka lebih dari 0.");
  if (!Number.isInteger(jumlah)) throw new Error("Jumlah harus bilangan bulat Rupiah, tanpa sen.");
  if (jumlah > MAX_JUMLAH) throw new Error(`Jumlah di atas ${rupiah(MAX_JUMLAH)}. Kalau memang benar, catat lewat aplikasi FinTrack.`);

  const tanggal = (input.tanggal || today).trim();
  if (!isValidDate(tanggal)) throw new Error(`Tanggal "${input.tanggal}" tidak valid. Pakai format YYYY-MM-DD.`);
  if (tanggal > today) throw new Error(`Tanggal ${formatDate(tanggal)} belum lewat. Paling lambat hari ini (${formatDate(today)}).`);

  const deskripsi = (input.deskripsi || "").trim();
  if (deskripsi.length > MAX_DESKRIPSI) throw new Error(`Deskripsi terlalu panjang (maks ${MAX_DESKRIPSI} karakter).`);

  const wanted = (input.kategori || "").trim().toLowerCase();
  if (!wanted) throw new Error("Kategori wajib diisi.");

  try {
    const inTransaction = (fn) => (outerTx ? fn(outerTx) : prisma.$transaction(fn));
    return await inTransaction(async (tx) => {
      const categories = await tx.category.findMany({ where: { user_id: userId }, orderBy: { name: "asc" } });
      const category = categories.find((c) => c.name.toLowerCase() === wanted);
      if (!category) {
        throw new Error(
          `Kategori "${input.kategori}" tidak ada. Kategori yang tersedia: ${categories.map((c) => c.name).join(", ")}. ` +
            "Kategori baru dibuat lewat aplikasi.",
        );
      }

      const date = new Date(`${tanggal}T00:00:00Z`);
      if (!input.allow_duplicate) {
        const twin = await tx.pengeluaran.findFirst({
          where: {
            user_id: userId,
            tanggal: date,
            kategori: category.name,
            jumlah,
            deskripsi: deskripsi || null,
            created_at: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
          },
          orderBy: { id: "desc" },
        });
        if (twin) {
          return {
            status: "tidak_disimpan_kemungkinan_dobel",
            pesan:
              "Catatan yang sama persis baru saja disimpan (kurang dari 10 menit lalu). Tanyakan ke pengguna apakah ini " +
              "transaksi kedua; kalau ya, panggil lagi dengan allow_duplicate=true.",
            catatan_yang_sudah_ada: { id: twin.id, tanggal, kategori: twin.kategori, jumlah_rp: rupiah(twin.jumlah), deskripsi: twin.deskripsi || "" },
          };
        }
      }

      // Bentuk data sama dengan createPengeluaran di backend
      const created = await tx.pengeluaran.create({
        data: { user_id: userId, jumlah, kategori: category.name, deskripsi: deskripsi || null, tanggal: date },
      });

      const month = tanggal.slice(0, 7);
      const [y, m] = month.split("-").map(Number);
      const monthRows = await tx.pengeluaran.findMany({
        where: { user_id: userId, tanggal: { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) } },
        select: { jumlah: true },
      });

      const result = {
        status: rollback ? "uji_coba_dibatalkan" : "tersimpan",
        id: created.id,
        tanggal,
        tanggal_teks: formatDate(tanggal),
        kategori: category.name,
        emoji: categoryEmoji(category.emoji),
        jumlah: created.jumlah,
        jumlah_rp: rupiah(created.jumlah),
        deskripsi: created.deskripsi || "",
        total_bulan_itu_rp: rupiah(sum(monthRows)),
      };
      if (rollback) throw new Rollback(result);
      return result;
    });
  } catch (error) {
    if (error instanceof Rollback) return error.result;
    throw error;
  }
}

module.exports = { addExpense, MAX_JUMLAH, MAX_DESKRIPSI };
