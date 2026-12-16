// Salinan fungsi dari frontend-fintrack/src/lib/format.js (repo terpisah, tidak bisa di-import).
const formatRupiah = (value) => new Intl.NumberFormat("id-ID").format(Number(value) || 0);

const rupiah = (value) => `Rp${formatRupiah(value)}`;

const percent = (value) => `${value.toFixed(1).replace(".", ",")}%`;

const DEFAULT_EMOJI = "🗂️";
// Tanda ➕ hitam (bawaan lama kategori "lainnya") tidak terlihat di mode gelap
const categoryEmoji = (emoji) => (!emoji || emoji === "➕" ? DEFAULT_EMOJI : emoji);

module.exports = { formatRupiah, rupiah, percent, categoryEmoji };
