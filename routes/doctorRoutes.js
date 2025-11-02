// routes/doctorRoutes.js
import express from "express";
import {
  // public
  loginDoctor,
  registerDoctor,
  listApprovedDoctorsPublic,
  getDoctorAvailableDates,   // GET /api/doctors/:id/available-dates
  getDoctorTimeSlots,        // GET /api/doctors/:id/time-slots?day=YYYY-MM-DD

  // protected
  getDoctorAppointments,
  logDoctorActivity,
  listMySlots,               // <-- NEW: aggregated slots for the authenticated doctor
   createMyRequest,
  listMyRequests,
  getMyRequest,
} from "../controllers/doctorController.js";

import { requireDoctorAuth } from "../middleware/auth.js";

import {
  getAppointmentDetails,
  upsertEncounter,
  addCondition,
  addMedication,
  addDiagnostic,
  addCarePlan,
  
} from "../controllers/doctorDetails.controller.js";

const router = express.Router();

console.log("✅ doctorRoutes.js loaded");

// ---- helpers ----
function ensureValidId(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }
  return next();
}
function ensureSelfDoctor(req, res, next) {
  const paramId = Number(req.params.id);
  if (!Number.isFinite(paramId) || paramId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }
  if (Number(req.user?.id) !== paramId) {
    return res.status(403).json({ message: "Forbidden" });
  }
  return next();
}

// ----------------------------- Public routes -----------------------------
// simple health-check
router.get("/test", (_req, res) => res.send("doctorRoutes OK"));

// list approved doctors (public for patient browsing)
router.get("/approved-public", listApprovedDoctorsPublic);

// available dates for a doctor (public)
router.get("/:id/available-dates", ensureValidId, getDoctorAvailableDates);

// time slots for a specific day (public, patient-facing)
router.get("/:id/time-slots", ensureValidId, getDoctorTimeSlots);

// registration + login (public)
router.post("/register", registerDoctor);
router.post("/login", loginDoctor);

// ---------------------------- Protected routes ---------------------------
router.use(requireDoctorAuth);

// doctor’s own appointments
router.get("/me/appointments", (req, res, next) => {
  req.params.id = String(req.user.id);
  return getDoctorAppointments(req, res, next);
});
router.get("/:id/appointments", ensureSelfDoctor, getDoctorAppointments);

// doctor’s own aggregated slots (read-only, computed counts)
router.get("/me/slots", (req, res, next) => {
  req.params.id = String(req.user.id);
  return listMySlots(req, res, next);
});
router.get("/:id/slots", ensureSelfDoctor, listMySlots);

// Details view + write endpoints
router.get("/appointments/:id/details", getAppointmentDetails);
router.put("/appointments/:id/encounter", upsertEncounter);
router.post("/appointments/:id/conditions", addCondition);
router.post("/appointments/:id/medications", addMedication);
router.post("/appointments/:id/diagnostics", addDiagnostic);
router.post("/appointments/:id/care-plan", addCarePlan);

// activity logging
router.post("/activity", logDoctorActivity);

// Doctor self-service requests ✅
router.post("/me/requests", createMyRequest);
router.get ("/me/requests", listMyRequests);
router.get ("/me/requests/:id", getMyRequest);


export default router;
