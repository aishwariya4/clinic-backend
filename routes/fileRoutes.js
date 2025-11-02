// routes/fileRoutes.js
import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";

const router = express.Router();

/* ----------------------------- Config & Paths ---------------------------- */
const BASE_UPLOAD_DIR = process.env.UPLOAD_DIR || "uploads"; // e.g., /var/lib/clinichub/uploads
const FILES_SUBDIR = "files"; // keep general uploads separate from avatars etc.
const ABS_BASE_DIR = path.resolve(BASE_UPLOAD_DIR, FILES_SUBDIR);

// Ensure directory exists at boot
if (!fs.existsSync(ABS_BASE_DIR)) {
  fs.mkdirSync(ABS_BASE_DIR, { recursive: true });
}

/* ------------------------------ Multer Setup ----------------------------- */
// Allow only these extensions / mimetypes (tune as needed)
const ALLOWED_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".pdf", ".txt", ".csv", ".docx"];
const ALLOWED_MIME = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

// Random filename + safe extension (no user-provided name)
function makeSafeFilename(originalname = "") {
  const ext = path.extname(originalname).toLowerCase();
  const safeExt = ALLOWED_EXTS.includes(ext) ? ext : ".bin";
  const rand = crypto.randomBytes(16).toString("hex");
  return `${rand}${safeExt}`;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, ABS_BASE_DIR),
  filename: (_req, file, cb) => cb(null, makeSafeFilename(file.originalname)),
});

const upload = multer({
  storage,
  limits: {
    // 10 MB default limit (bump if you need larger files)
    fileSize: parseInt(process.env.MAX_UPLOAD_BYTES || `${10 * 1024 * 1024}`, 10),
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME.includes(file.mimetype)) return cb(null, true);
    cb(new Error("Invalid file type"));
  },
});

/* --------------------------------- Routes -------------------------------- */
// ✅ Upload file
// Form field name must be: `file`
router.post("/upload", (req, res, next) =>
  upload.single("file")(req, res, (err) => {
    if (err) return res.status(400).json({ message: err.message });
    if (!req.file) return res.status(400).json({ message: "No file uploaded" });

    // Return only the server filename; frontend can store/display this
    return res.status(200).json({
      message: "File uploaded successfully",
      fileName: req.file.filename,
      // Optional absolute URL if you serve /uploads statically in server.js:
      // fileUrl: `/uploads/${FILES_SUBDIR}/${req.file.filename}`,
    });
  })
);

// ✅ Download file
router.get("/download/:filename", (req, res) => {
  // Normalize the requested filename (basename strips any path parts)
  const safeName = path.basename(String(req.params.filename || ""));
  if (!safeName) return res.status(400).json({ message: "Invalid filename" });

  const absFilePath = path.resolve(ABS_BASE_DIR, safeName);

  // Path traversal guard: ensure resolved path is inside our base dir
  if (!absFilePath.startsWith(ABS_BASE_DIR + path.sep)) {
    return res.status(400).json({ message: "Invalid path" });
    }

  if (!fs.existsSync(absFilePath)) {
    return res.status(404).json({ message: "File not found" });
  }

  // Set a generic download name (we don't store the original name)
  const downloadName = safeName; // or change to a friendlier name if you track metadata
  return res.download(absFilePath, downloadName);
});

export default router;
