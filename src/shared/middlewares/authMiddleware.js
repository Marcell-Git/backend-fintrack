const prisma = require("../../config/database");
const { verifySupabaseToken, isOAuthClientToken } = require("../auth/supabaseToken");

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];

    if (!token) {
      return res
        .status(401)
        .json({ message: "Access denied. No token provided." });
    }

    let authId;
    try {
      const payload = await verifySupabaseToken(token);
      // Token OAuth (mis. milik Claude lewat connector MCP) hanya untuk /mcp, bukan API aplikasi
      if (isOAuthClientToken(payload)) {
        return res.status(403).json({ message: "Token aplikasi pihak ketiga tidak boleh memakai API ini." });
      }
      authId = payload.sub;
    } catch (error) {
      return res.status(401).json({ message: "Invalid token." });
    }

    const user = await prisma.user.findUnique({
      where: { auth_id: authId },
      select: {
        id: true,
        email: true,
        auth_id: true,
      },
    });

    if (!user) {
      return res.status(403).json({
        message: "User not registered. Please sign up first.",
      });
    }

    req.user = {
      id: user.id,
      email: user.email,
      auth_id: authId,
    };
    next();
  } catch (error) {
    // Error database/JWKS bukan berarti token tidak valid — jangan bikin user ter-logout
    console.error("Auth middleware error:", error);
    return res.status(503).json({ message: "Service temporarily unavailable." });
  }
};

module.exports = verifyToken;
