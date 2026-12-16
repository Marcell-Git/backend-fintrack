// Salinan fungsi dari frontend-fintrack/src/lib/date.js (repo terpisah, tidak bisa di-import).
// Kalau aturan tanggal di aplikasi berubah, ubah juga di sini.
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

// Server berjalan di UTC, jadi "hari ini" dihitung dalam waktu Indonesia (WIB).
function nowInJakarta(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { today: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

// "2026-12-12" -> { year: 2026, month: 12, day: 12 }
function splitDate(date) {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return { year, month, day };
}

function addDays(date, amount) {
  const { year, month, day } = splitDate(date);
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
}

const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// "2026-01", -1 -> "2025-12"
function shiftMonth(key, amount) {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + amount, 1)).toISOString().slice(0, 7);
}

module.exports = { MONTHS, nowInJakarta, splitDate, addDays, daysInMonth, shiftMonth };
