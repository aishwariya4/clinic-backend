// middleware/auth.js  (ESM)
import jwt from "jsonwebtoken";
import { config } from "../config.js";
/** Read "Bearer <token>" from Authorization header. */
function readBearer(req) {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}

export function requireAnyUser(req, res, next) {
  try {
    const token = readBearer(req);
    if (!token) return res.status(401).json({ message: "Unauthorized" });
    const payload = jwt.verify(token, config.jwtSecret);
    req.user = payload;
    next();
  } catch {
    return res.status(401).json({ message: "Unauthorized" });
  }
}

export function requirePatient(req, res, next) {
  requireAnyUser(req, res, (err) => {
    if (err) return; // already handled
    if (req.user?.role !== "patient") return res.status(401).json({ message: "Unauthorized" });
    next();
  });
}

export function requireAdmin(req, res, next) {
  requireAnyUser(req, res, (err) => {
    if (err) return;
    if (req.user?.role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    next();
  });
}

/** Factory: build a middleware that requires a specific role. */
function makeAuthMiddleware(requiredRole) {
  return function authMiddleware(req, res, next) {
    try {
      const token = readBearer(req);
      if (!token) return res.status(401).json({ message: "Missing token" });

        const secret = config.jwtSecret;
      if (!secret) {
        console.error("JWT secret not set");
        return res.status(500).json({ message: "Server misconfigured" });
      }

      const payload = jwt.verify(token, secret); // { id, role, email, ... }
      if (requiredRole && payload.role !== requiredRole) {
        return res.status(403).json({ message: "Forbidden" });
      }

      req.user = payload;
      // Convenience role-specific ids so older code keeps working:
      if (payload.role === "doctor")  req.doctorId  = payload.id;
      if (payload.role === "patient") req.patientId = payload.id;
      if (payload.role === "admin")   req.adminId   = payload.id;
      
      next();
    } catch (e) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }
  };
}

// Named exports expected by your routes:
export const requireAdminAuth  = makeAuthMiddleware("admin");
export const requireDoctorAuth = makeAuthMiddleware("doctor");
export const requirePatientAuth = makeAuthMiddleware("patient");

// Optional: if you ever need “any authenticated user”, export this too:
// export const requireAnyAuth = makeAuthMiddleware(null);
