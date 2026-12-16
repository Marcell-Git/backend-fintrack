// Logika baca data pengeluaran untuk tool MCP. Semua query lewat transaksi READ ONLY dan
// selalu difilter user_id milik pemanggil (dari token OAuth, atau FINTRACK_USER_ID untuk stdio lokal).
// Fungsi tanggal, format, dan stats disalin dari frontend (lib/) supaya hasilnya sama dengan aplikasi.
const { readOnly } = require("./db");
const { nowInJakarta, shiftMonth, splitDate, daysInMonth, MONTHS } = require("./lib/date");
const { rupiah, categoryEmoji, percent } = require("./lib/format");

// --- salinan frontend-fintrack/src/lib/stats.js ---
const amount = (t) => Number(t.jumlah) || 0;
const sum = (transactions) => transactions.reduce((total, t) => total + amount(t), 0);
const sumUntilDay = (transactions, day) =>
  sum(transactions.filter((t) => splitDate(t.tanggal).day <= day));
function totalsByMonth(transactions) {
  const months = {};
  for (const t of transactions) {
    const key = t.tanggal.slice(0, 7);
    months[key] ??= {};
    months[key][t.kategori] = (months[key][t.kategori] || 0) + amount(t);
  }
  return months;
}
// --- akhir salinan ---

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isValidDate = (s) => {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); // tolak 2026-02-30, 2026-13-01
};

const monthRange = (key) => {
  const [y, m] = key.split("-").map(Number);
  return { from: `${key}-01`, to: `${key}-${String(daysInMonth(y, m)).padStart(2, "0")}`, label: `${MONTHS[m - 1]} ${y}`, month: key };
};

const formatDate = (s) => {
  const { year, month, day } = splitDate(s);
  return `${day} ${MONTHS[month - 1]} ${year}`;
};

/**
 * Mengubah teks periode menjadi rentang tanggal (inklusif), berdasarkan "hari ini" di Asia/Jakarta.
 * Terima: today, yesterday, this_month, last_month, this_year, last_year,
 * YYYY, YYYY-MM, YYYY-MM-DD, atau YYYY-MM-DD..YYYY-MM-DD.
 */
function resolvePeriod(input, now = new Date()) {
  const { today } = nowInJakarta(now);
  const p = String(input || "this_month").trim().toLowerCase();
  const thisMonth = today.slice(0, 7);
  const year = Number(today.slice(0, 4));

  if (p === "today") return { from: today, to: today, label: `hari ini (${formatDate(today)})` };
  if (p === "yesterday") {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const y = d.toISOString().slice(0, 10);
    return { from: y, to: y, label: `kemarin (${formatDate(y)})` };
  }
  if (p === "this_month") return monthRange(thisMonth);
  if (p === "last_month") return monthRange(shiftMonth(thisMonth, -1));
  if (p === "this_year") return { from: `${year}-01-01`, to: `${year}-12-31`, label: `tahun ${year}`, year };
  if (p === "last_year") return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, label: `tahun ${year - 1}`, year: year - 1 };
  if (/^\d{4}$/.test(p)) return { from: `${p}-01-01`, to: `${p}-12-31`, label: `tahun ${p}`, year: Number(p) };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return monthRange(p);
  if (isValidDate(p)) return { from: p, to: p, label: formatDate(p) };

  const range = p.split("..");
  if (range.length === 2 && isValidDate(range[0]) && isValidDate(range[1])) {
    const [from, to] = range[0] <= range[1] ? range : [range[1], range[0]];
    return { from, to, label: `${formatDate(from)} – ${formatDate(to)}` };
  }
  throw new Error(
    `Periode "${input}" tidak dikenali. Pakai today, yesterday, this_month, last_month, this_year, last_year, YYYY, YYYY-MM, YYYY-MM-DD, atau YYYY-MM-DD..YYYY-MM-DD.`,
  );
}

// Kolom tanggal di database bertipe date (tanpa jam), jadi dibandingkan sebagai tanggal kalender.
async function fetchTransactions(userId, { from, to }) {
  const rows = await readOnly((tx) => tx.pengeluaran.findMany({
    where: {
      user_id: userId,
      tanggal: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) },
    },
    orderBy: [{ tanggal: "desc" }, { id: "desc" }],
  }));
  return rows.map((r) => ({
    id: r.id,
    tanggal: r.tanggal.toISOString().slice(0, 10),
    kategori: r.kategori,
    jumlah: Number(r.jumlah) || 0,
    deskripsi: r.deskripsi || "",
  }));
}

async function fetchEmojis(userId) {
  const cats = await readOnly((tx) => tx.category.findMany({ where: { user_id: userId }, select: { name: true, emoji: true } }));
  return Object.fromEntries(cats.map((c) => [c.name, categoryEmoji(c.emoji)]));
}

function byCategory(transactions) {
  const totals = {};
  for (const t of transactions) totals[t.kategori] = (totals[t.kategori] || 0) + amount(t);
  return totals;
}

// Hari yang sudah berjalan dalam periode (untuk rata-rata per hari): periode yang masih
// berlangsung dihitung sampai hari ini, periode yang sudah lewat dihitung penuh.
function elapsedDays({ from, to }, today) {
  if (today < from) return 0;
  const end = today < to ? today : to;
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

const pct = (part, whole) => (whole > 0 ? percent((part / whole) * 100) : "0,0%");

async function getSpendingSummary(userId, { period }) {
  const range = resolvePeriod(period);
  const { today } = nowInJakarta();
  // Berurutan, bukan Promise.all: pool koneksi hanya 1 (serverless)
  const transactions = await fetchTransactions(userId, range);
  const emojis = await fetchEmojis(userId);

  const total = sum(transactions);
  const days = elapsedDays(range, today);
  const categories = Object.entries(byCategory(transactions))
    .sort((a, b) => b[1] - a[1])
    .map(([name, value]) => ({
      kategori: name,
      emoji: emojis[name] || categoryEmoji(),
      total: value,
      total_rp: rupiah(value),
      persen: pct(value, total),
      jumlah_transaksi: transactions.filter((t) => t.kategori === name).length,
    }));

  const result = {
    periode: range.label,
    dari: range.from,
    sampai: range.to,
    zona_waktu: "Asia/Jakarta",
    total,
    total_rp: rupiah(total),
    jumlah_transaksi: transactions.length,
    rata_rata_per_hari_rp: days > 0 ? rupiah(Math.round(total / days)) : null,
    hari_dihitung: days,
    per_kategori: categories,
  };

  if (range.year) {
    const months = {};
    for (const t of transactions) months[t.tanggal.slice(0, 7)] = (months[t.tanggal.slice(0, 7)] || 0) + amount(t);
    result.per_bulan = Object.keys(months)
      .sort()
      .map((key) => ({ bulan: monthRange(key).label, total: months[key], total_rp: rupiah(months[key]) }));
  }
  return result;
}

async function listTransactions(userId, { period, kategori, search, limit = 50 }) {
  const range = resolvePeriod(period);
  let transactions = await fetchTransactions(userId, range);

  if (kategori) {
    const k = kategori.trim().toLowerCase();
    transactions = transactions.filter((t) => t.kategori.toLowerCase() === k);
  }
  if (search) {
    const s = search.trim().toLowerCase();
    transactions = transactions.filter((t) => t.deskripsi.toLowerCase().includes(s) || t.kategori.toLowerCase().includes(s));
  }

  const total = sum(transactions);
  const shown = transactions.slice(0, limit);
  return {
    periode: range.label,
    dari: range.from,
    sampai: range.to,
    filter: { kategori: kategori || null, cari: search || null },
    jumlah_cocok: transactions.length,
    ditampilkan: shown.length,
    total_semua_yang_cocok: total,
    total_semua_yang_cocok_rp: rupiah(total),
    transaksi: shown.map((t) => ({
      id: t.id,
      tanggal: t.tanggal,
      tanggal_teks: formatDate(t.tanggal),
      kategori: t.kategori,
      jumlah: t.jumlah,
      jumlah_rp: rupiah(t.jumlah),
      deskripsi: t.deskripsi,
    })),
  };
}

const signedRupiah = (n) => (n > 0 ? `+${rupiah(n)}` : n < 0 ? `-${rupiah(-n)}` : rupiah(0));
const change = (a, b) => (b > 0 ? `${a >= b ? "+" : ""}${percent(((a - b) / b) * 100)}` : null);

async function comparePeriods(userId, { period_a, period_b, same_day_cutoff = true }) {
  const { today } = nowInJakarta();
  const a = resolvePeriod(period_a);
  const b = resolvePeriod(period_b ?? "last_month");

  const ta = await fetchTransactions(userId, a);
  let tb = await fetchTransactions(userId, b);

  // Sama seperti dashboard: bulan berjalan dibandingkan dengan bulan pembanding
  // hanya sampai tanggal yang sama (sumUntilDay).
  let note = null;
  if (same_day_cutoff && a.month === today.slice(0, 7) && b.month && b.month !== a.month) {
    const day = splitDate(today).day;
    tb = tb.filter((t) => splitDate(t.tanggal).day <= day); // = sumUntilDay di aplikasi
    note = `${b.label} hanya dihitung sampai tanggal ${day}, sama seperti perbandingan di dashboard FinTrack.`;
  }

  const totalA = sum(ta);
  const totalB = sum(tb);
  const catA = byCategory(ta);
  const catB = byCategory(tb);
  const names = [...new Set([...Object.keys(catA), ...Object.keys(catB)])];

  return {
    periode_a: { label: a.label, dari: a.from, sampai: a.to, total: totalA, total_rp: rupiah(totalA), jumlah_transaksi: ta.length },
    periode_b: { label: b.label, dari: b.from, sampai: b.to, total: totalB, total_rp: rupiah(totalB), jumlah_transaksi: tb.length },
    catatan: note,
    selisih: totalA - totalB,
    selisih_rp: signedRupiah(totalA - totalB),
    perubahan_persen: change(totalA, totalB),
    per_kategori: names
      .map((name) => {
        const va = catA[name] || 0;
        const vb = catB[name] || 0;
        return { kategori: name, a_rp: rupiah(va), b_rp: rupiah(vb), selisih: va - vb, selisih_rp: signedRupiah(va - vb), perubahan_persen: change(va, vb) };
      })
      .sort((x, y) => Math.abs(y.selisih) - Math.abs(x.selisih)),
  };
}

module.exports = {
  sum,
  sumUntilDay,
  totalsByMonth,
  isValidDate,
  formatDate,
  resolvePeriod,
  getSpendingSummary,
  listTransactions,
  comparePeriods,
};
