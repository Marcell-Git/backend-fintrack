# Server MCP FinTrack

Tool untuk Claude: `get_spending_summary`, `list_transactions`, `compare_periods` (baca, transaksi READ ONLY)
dan `add_expense` (satu-satunya yang menulis; hanya menambah, tidak mengubah/menghapus).
User selalu ditentukan dari luar tool, tidak pernah dari parameter.

## Remote: `POST /mcp` (Claude web/HP, Claude Code, Claude Desktop)

- Streamable HTTP, stateless (server baru per request, cocok untuk Vercel).
- Login: Supabase Auth OAuth 2.1 Server. Tanpa token → `401` + `WWW-Authenticate` yang menunjuk
  `/.well-known/oauth-protected-resource/mcp`; metadata itu menyebut `${SUPABASE_URL}/auth/v1` sebagai authorization server.
- Hanya token OAuth (punya klaim `client_id`, issuer project ini, audience `authenticated`) yang diterima.
  User = `users.auth_id` = klaim `sub`.
- Sebaliknya, `authMiddleware` dan `/api/auth/register` menolak token OAuth (403): token Claude tidak bisa memakai API aplikasi.
- Halaman izin ada di frontend: `/oauth/consent`.

Pengaturan Supabase (Authentication → OAuth Server): aktif, Authorization Path `/oauth/consent`,
dynamic client registration aktif. Site URL harus alamat frontend produksi.

Env opsional: `MCP_PUBLIC_URL` (mis. `https://backend-fintrack-gules.vercel.app`) untuk mengunci URL di metadata.

## Lokal: stdio

```bash
FINTRACK_USER_ID=6 npm run mcp:stdio
```

User dari `FINTRACK_USER_ID`; `.env` backend dibaca walaupun dijalankan dari folder lain. Hanya untuk mesin sendiri.

## Uji (tidak meninggalkan data)

```bash
TEST_USER_ID=6 FINTRACK_USER_ID=6 npm run test:mcp
```

`lib/date.js` dan `lib/format.js` (serta fungsi stats di `spending.js`) disalin dari frontend.
Kalau rumus di aplikasi berubah, ubah juga di sini.
