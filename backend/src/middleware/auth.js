const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");

const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : null;

  if (!token) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const secret = process.env.JWT_SECRET;

  if (!secret) {
    console.error("JWT_SECRET is not configured");
    return res.status(500).json({ message: "Server configuration error" });
  }

  try {
    const claims = jwt.verify(token, secret);
    if (!/^[1-9]\d*$/.test(String(claims.id))) return res.status(401).json({ message: "Invalid token" });
    const user = await prisma.users.findUnique({ where: { id: BigInt(claims.id) }, select: { id: true, username: true, role: true, is_active: true } });
    if (!user || user.is_active === false) return res.status(401).json({ message: "Account is inactive" });
    req.user = { id: String(user.id), username: user.username, role: user.role };
  } catch (error) {
    if (["JsonWebTokenError", "TokenExpiredError", "NotBeforeError"].includes(error.name)) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }
    console.error("Authentication lookup failed:", error);
    return res.status(503).json({ message: "Authentication service unavailable" });
  }
  return next();
};

const authorize = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: "Forbidden" });
  }

  return next();
};

module.exports = {
  authenticate,
  authorize,
};
