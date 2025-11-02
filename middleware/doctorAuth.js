// backend/middleware/adminAuth.js
import jwt from "jsonwebtoken";
import { config } from "../config.js";

export function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ message: "Unauthorized" });

  try {
    const payload = jwt.verify(token, config.jwtSecret); // ⬅️ no options; no maxAge
    if (payload.role !== "doctor") {
      return res.status(403).json({ message: "Forbidden" });
    }
    req.adminId = payload.id;
    return next();
  } catch (e) {
    return res.status(401).json({ message: "Invalid token" });
  }
}