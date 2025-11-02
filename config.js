// config.js
import dotenv from "dotenv";
dotenv.config();

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env: ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === "production";

export const config = {
  isProd,
  port: parseInt(process.env.PORT || "5000", 10),

  // CORS: strict in prod, relaxed in dev
  corsOrigins: (() => {
    if (!isProd) return true; // reflect request origin in dev
    const list = (process.env.CORS_ORIGINS || "")
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    if (!list.length) throw new Error("CORS_ORIGINS required in production");
    return list;
  })(),

  // Database: prefer DATABASE_URL if provided (common in cloud hosts)
  db: {
    url: process.env.DATABASE_URL || null,
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "",
    host: process.env.DB_HOST || "localhost",
    port: parseInt(process.env.DB_PORT || "5432", 10),
    name: process.env.DB_NAME || "patient_appointment",
    ssl: process.env.DB_SSL === "true",
  },

  jwtSecret: required("JWT_SECRET"),
};
