const prisma = require("../../config/database");
const {
  seedDefaultCategories,
} = require("../categories/defaultCategories");

const USERNAME_MAX_LENGTH = 50;

// Rapikan spasi; string kosong dianggap tidak ada
const normalizeUsername = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed || null;
};

const { verifySupabaseToken, isOAuthClientToken } = require("../../shared/auth/supabaseToken");

const register = async (req, res) => {
  try {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];

    if (!token) {
      return res.status(401).json({ message: "No token provided." });
    }

    try {
      const payload = await verifySupabaseToken(token);
      // Token OAuth pihak ketiga (mis. Claude) tidak boleh mendaftarkan/mengubah akun
      if (isOAuthClientToken(payload)) {
        return res.status(403).json({ message: "Token aplikasi pihak ketiga tidak boleh memakai API ini." });
      }
      const authId = payload.sub;
      const email = payload.email || authId;
      // Login Google mengirim nama lewat full_name/name; akun email lama lewat username
      const metadata = payload.user_metadata || {};
      const metadataUsername =
        normalizeUsername(metadata.username || metadata.full_name || metadata.name)
          ?.slice(0, USERNAME_MAX_LENGTH)
          .trim() || null;

      const existingUser = await prisma.user.findUnique({
        where: { auth_id: authId },
        select: { id: true, username: true },
      });

      const newUser = await prisma.user.upsert({
        where: { auth_id: authId },
        update: {
          email,
          auth_id: authId,
          // Jangan timpa username yang sudah diubah user lewat halaman Akun
          ...(!existingUser?.username && metadataUsername ? { username: metadataUsername } : {}),
        },
        create: {
          email,
          auth_id: authId,
          username: metadataUsername,
        },
      });

      if (!existingUser) {
        await seedDefaultCategories(newUser.id, prisma);
      }

      res.status(201).json({
        message: "User registered successfully",
        user: {
          id: newUser.id,
          email: newUser.email,
        },
      });
    } catch (err) {
      console.error("[AUTH:REGISTER]", err?.message || err);
      res.status(400).json({ message: "Invalid token or registration failed." });
    }
  } catch (error) {
    res.status(400).json({ message: "Invalid token or registration failed." });
  }
};

const getMe = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        email: true,
        username: true,
        created_at: true,
      },
    });

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateMe = async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);

    if (!username) {
      return res.status(400).json({ message: "Username wajib diisi." });
    }
    if (username.length > USERNAME_MAX_LENGTH) {
      return res
        .status(400)
        .json({ message: `Username maksimal ${USERNAME_MAX_LENGTH} karakter.` });
    }

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: { username },
      select: {
        id: true,
        email: true,
        username: true,
        created_at: true,
      },
    });

    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  register,
  getMe,
  updateMe,
};
