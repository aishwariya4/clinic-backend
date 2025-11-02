import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import multer from "multer";


import { requirePatientAuth } from "../middleware/auth.js";
import {
  registerPatient,
  loginPatient,
  getMe,
  updateMe,
  changePassword,
  updateAvatar,
  deleteMe,
  listMyAppointments,
  createAppointment,
  getMyAppointments,
  rescheduleMyAppointment,
  cancelMyAppointment,
} from "../controllers/patientController.js";

import {
  joinWaitlist,
  myWaitlist,
  cancelWaitlist,
  acceptWaitlistOffer,
  declineWaitlistOffer,
} from "../controllers/waitlistController.js";

const router = express.Router();

/* Public auth */
router.post("/register", registerPatient);
router.post("/login", loginPatient);

/* Public → secured lists */
router.get("/me/appointments", requirePatientAuth, listMyAppointments);
router.get("/appointments/my", requirePatientAuth, getMyAppointments);

/* Create booking */
router.post("/appointments", requirePatientAuth, createAppointment);

/* Everything below requires auth */
router.use(requirePatientAuth);

/* Profile */
router.get("/me", getMe);
router.put("/me", updateMe);
router.put("/me/password", changePassword);
router.delete("/me", deleteMe);

/* Reschedule + Cancel */
router.put("/appointments/:id/reschedule", rescheduleMyAppointment);
router.delete("/appointments/:id", cancelMyAppointment)


/* Waitlist */
router.use(requirePatientAuth);
router.post("/waitlist/:id/cancel", cancelWaitlist);
router.post("/waitlist/offers/:id/accept", acceptWaitlistOffer);
router.post("/waitlist/offers/:id/decline", declineWaitlistOffer);
router.post("/waitlist", joinWaitlist);
router.get("/waitlist/my", myWaitlist);

/* Avatar upload */
const baseUploadDir = process.env.UPLOAD_DIR || "uploads";
const avatarDir = path.join(baseUploadDir, "avatars");
if (!fs.existsSync(avatarDir)) fs.mkdirSync(avatarDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, avatarDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(ext) ? ext : ".png";
    cb(null, crypto.randomBytes(16).toString("hex") + safeExt);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    /^image\/(png|jpe?g|webp)$/.test(file.mimetype) ? cb(null, true) : cb(new Error("Invalid image type")),
});

router.put(
  "/me/avatar",
  (req, res, next) => upload.single("avatar")(req, res, (err) => (err ? res.status(400).json({ message: err.message }) : next())),
  updateAvatar
);

export default router;
