import cors from "cors";
import { config } from "./config.js";
import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";

import adminRoutes from "./routes/adminRoutes.js";
import doctorRoutes from "./routes/doctorRoutes.js";
import fileRoutes from "./routes/fileRoutes.js";
import patientRoutes from "./routes/patientRoutes.js";

// delayed notifications worker
import { startOutboxWorker } from "./utils/notifyQueue.js";

const app = express();

/* --------------------------- hardening --------------------------- */
app.disable("x-powered-by");
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));

/* ------------------------------ CORS ----------------------------- */
app.use(cors({
  origin: config.corsOrigins,
  methods: ["GET","POST","PUT","PATCH","DELETE","OPTIONS"],
  allowedHeaders: ["Content-Type","Authorization"],
  exposedHeaders: ["Content-Disposition"],
  credentials: true,
  optionsSuccessStatus: 204,
}));

/* ---------------------------- parsing ---------------------------- */
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

/* ----------------------------- logging --------------------------- */
app.use((req, _res, next) => { console.log("➡️", req.method, req.url); next(); });

/* ------------------------------ static --------------------------- */
app.use("/uploads", express.static("uploads"));

/* --------------------------------- API --------------------------- */
app.use("/api/admins", adminRoutes);
app.use("/api/doctors", doctorRoutes);
app.use("/api/files", fileRoutes);
app.use("/api/patients", patientRoutes);

/* ------------------------------ health --------------------------- */
app.get("/", (_req, res) => res.send("API is running..."));

/* ------------------------------- 404 ----------------------------- */
app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

/* -------------------------- error handler ------------------------ */
app.use((err, _req, res, _next) => {
  console.error("❌ Unhandled error:", err);
  res.status(err.status || 500).json({ message: err.message || "Server error" });
});

/* ----------------------- start background worker ----------------- */
// Start AFTER routes are mounted; guard to avoid duplicates
if (!global.__OUTBOX_WORKER_STARTED__) {
  startOutboxWorker(); // runs every minute, uses SKIP LOCKED
  global.__OUTBOX_WORKER_STARTED__ = true;
  console.log("📬 Outbox worker started");
}

/* ----------------------------- boot ------------------------------ */
if (!config.jwtSecret) {
  console.warn("⚠️ JWT_SECRET is not set. Set it in your .env for auth to work.");
}

app.listen(config.port, () => {
  console.log(`🚀 Server running at http://localhost:${config.port} (prod=${config.isProd})`);
});

// (optional) catch unhandled promise rejections
process.on("unhandledRejection", (err) => {
  console.error("UnhandledRejection:", err);
});
