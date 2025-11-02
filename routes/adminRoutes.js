// backend/routes/adminRoutes.js
import express from "express";
import { requireAdmin } from "../middleware/adminAuth.js";

import {
  approveDoctor,
  getAdminDashboardStats,
  getAllAdmins,
  getApprovedDoctors,
  getDoctorActivityLogs,
  getUnapprovedDoctors,

  // public availability for booking UI (derived from doctor_time_slots)
  listDoctorSlotDays,
  listDoctorSlotsForDay,

  // admin slot CRUD
  listDoctorSlots,
  setDoctorSlots,
  deleteDoctorSlots,

  // auth
  loginAdmin,

   // ⬇️ doctor request queue (admin)
  listDoctorRequestsAdmin,
  approveDoctorRequest,
  rejectDoctorRequest,
} from "../controllers/adminController.js";

import {
  exportPatientData,
  getPatient,
  getPatientsPagedWithStats,
  listPatientAppointments,
  setPatientStatus,
  listPatientWaitlist,
} from "../controllers/adminPatientsController.js";

import { getAppointmentsByDepartment } from "../controllers/metricsController.js";
import {
  listAppointments,
  createAppointmentAdmin,
  rescheduleAppointmentAdmin,
  setAppointmentStatusAdmin,
  deleteAppointmentAdmin,
} from "../controllers/adminAppointmentsController.js";


const router = express.Router();

/* ---------- param & validators ---------- */
router.param("id", (req, res, next, v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }
  req.doctorId = n;
  next();
});

function validateDay(req, _res, next) {
  const d = (req.query?.day || req.body?.day || "").slice(0, 10);
  req.day = d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  if (d && !req.day) return next({ status: 400, message: "Invalid day (YYYY-MM-DD)" });
  next();
}

function validateTime(req, _res, next) {
  const t = (req.query?.time || req.body?.time || "");
  req.hhmm = t && /^\d{2}:\d{2}$/.test(t) ? t : null;
  if (t && !req.hhmm) return next({ status: 400, message: "Invalid time (HH:MM)" });
  next();
}

// Apply validators to admin slot endpoints
router.use("/doctor/:id/slots", validateDay, validateTime);

/* ----------------------------- Public endpoints ----------------------------- */
// Admin login
router.post("/login", loginAdmin);

// Public read-only availability (no admin auth)
router.get("/public/doctors/:id/days", listDoctorSlotDays);
router.get("/public/doctors/:id/slots", validateDay, listDoctorSlotsForDay);

/* ---------------------------- Protected (admin) ----------------------------- */
router.use(requireAdmin);

// Admins
router.get("/", getAllAdmins);

// Slot days (distinct future days that have slots)
router.get("/doctor/:id/slot-days", listDoctorSlotDays);


// Doctor schedule-change / leave requests (admin queue)
router.get ("/doctor-requests",            listDoctorRequestsAdmin);     // ?status=pending|approved|rejected&doctor_id=#
router.post("/doctor-requests/:id/approve", approveDoctorRequest);       // { decision_note }
router.post("/doctor-requests/:id/reject",  rejectDoctorRequest);        // { decision_note }


// Doctor slots (CRUD)
router.get   ("/doctor/:id/slots", listDoctorSlots);     // ?day=YYYY-MM-DD optional
router.put   ("/doctor/:id/slots", setDoctorSlots);      // { day, times[], capacity? }
router.delete("/doctor/:id/slots", deleteDoctorSlots);   // ?day=...&time=...

/* Patients */
router.get("/patients", getPatientsPagedWithStats);
router.get("/patients/:id", getPatient);
router.put("/patients/:id/status", setPatientStatus);
router.get("/patients/:id/appointments", listPatientAppointments);
router.get("/patients/:id/export", exportPatientData);
router.get("/patients/:id/waitlist", listPatientWaitlist);

/* Doctors: approval + lists */
router.get("/unapproved-doctors", getUnapprovedDoctors);
router.get("/approved-doctors",   getApprovedDoctors);
router.put("/approve-doctor/:id", approveDoctor);
router.patch("/doctors/:id/approve", approveDoctor);

/* Activity logs + dashboard */
router.get("/activity-logs",   getDoctorActivityLogs);
router.get("/dashboard-stats", getAdminDashboardStats);

/* Admin-managed appointments */
router.get   ("/appointments",                listAppointments);
router.post  ("/appointments",                createAppointmentAdmin);
router.put   ("/appointments/:id/reschedule", rescheduleAppointmentAdmin);
router.put   ("/appointments/:id/status",     setAppointmentStatusAdmin);
router.delete("/appointments/:id",            deleteAppointmentAdmin);

/* Metrics */
router.get("/metrics/appointments-by-dept", getAppointmentsByDepartment);

/* Healthcheck */
router.get("/test", (_req, res) => res.send("adminRoutes ok"));

export default router;
