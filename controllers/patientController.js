// controllers/patientController.js
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../database.js";
import { logAudit } from "../utils/audit.js";
import { advanceWaitlist } from "../services/waitlistServices.js";
import { config } from "../config.js";


/* ------------------------------ helpers ------------------------------ */
const bad     = (res, m) => res.status(400).json({ message: m });
const unauth  = (res, m = "Unauthorized") => res.status(401).json({ message: m });
const notFound= (res, m = "Not found") => res.status(404).json({ message: m });
const fail    = (res, e, tag) => { console.error(tag, e); return res.status(500).json({ message: "Server error" }); };

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isoDate    = /^\d{4}-\d{2}-\d{2}$/;

// validators
const isISODate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const isHHMM = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));


/* ----------------------------- AUTH: REGISTER ----------------------------- */
export const registerPatient = async (req, res) => {
  const name = String(req.body.name || "").trim();
  const emailRaw = String(req.body.email || "").trim();
  const email = emailRaw.toLowerCase();
  const password = String(req.body.password || "");

  if (!name || !email || !password) return bad(res, "All fields are required");
  if (!emailRegex.test(email))       return bad(res, "Invalid email format");
  if (password.length < 8)          return bad(res, "Password must be at least 8 characters");

  try {
    const pre = await pool.query(
      `SELECT 1 FROM public.patients WHERE LOWER(email) = $1`,
      [email]
    );
    if (pre.rows.length > 0) return bad(res, "Email already registered");

    const hashed = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO public.patients (name, email, password)
       VALUES ($1, $2, $3)
       RETURNING id, patient_code, name, email, created_at`,
      [name, email, hashed]
    );
    return res.status(201).json({ message: "Registered successfully", patient: rows[0] });
  } catch (e) {
    if (e.code === "23505") return bad(res, "Email already registered");
    return fail(res, e, "Registration error:");
  }
};

/* -------------------------------- AUTH: LOGIN ----------------------------- */
export const loginPatient = async (req, res) => {
  const emailRaw = String(req.body.email || "").trim();
  const email = emailRaw.toLowerCase();
  const password = String(req.body.password || "");

  if (!email || !password) return bad(res, "Email and password are required");
  if (!config.jwtSecret) return fail(res, new Error("JWT_SECRET missing"), "Config error:");

  try {
    const result = await pool.query(
      `SELECT id, patient_code, name, email, password
         FROM public.patients
        WHERE LOWER(email) = $1
        LIMIT 1`,
      [email]
    );
    if (result.rows.length === 0) return unauth(res, "Invalid email or password");

    const patient = result.rows[0];
    const ok = await bcrypt.compare(password, patient.password);
    if (!ok) return unauth(res, "Invalid email or password");

    const token = jwt.sign(
      { id: patient.id, email: patient.email, role: "patient" },
      config.jwtSecret,
      { expiresIn: "1d" }
    );

    return res.json({
      message: "Login successful",
      token,
      patient: { id: patient.id, code: patient.patient_code, name: patient.name, email: patient.email }
    });
  } catch (err) {
    return fail(res, err, "Login error:");
  }
};

/* ------------------------------- ADMIN: LIST ------------------------------ */
export const getAllPatients = async (req, res) => {
  if (!req.user?.id || req.user?.role !== "admin") return unauth(res);
  try {
    const result = await pool.query(
      `SELECT id, patient_code, name, email, created_at, is_active, verified
         FROM public.patients
        ORDER BY id ASC`
    );
    logAudit({
      actorAdminId: req.user.id,
      action: "view_patient_list",
      purpose: "admin_management",
      metadata: { route: "/api/patients", count: result.rowCount }
    }).catch(() => {});
    return res.json(result.rows);
  } catch (error) {
    return fail(res, error, "Error fetching patients:");
  }
};

/* ------------------------------ PROFILE: GET ------------------------------ */
export const getMe = async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, patient_code, name, email, phone, dob::text, gender, address, avatar_url,
              created_at, updated_at
         FROM public.patients
        WHERE id = $1`,
      [req.user.id]
    );
    return res.json(rows[0] || {});
  } catch (e) {
    return fail(res, e, "getMe");
  }
};

/* ---------------------------- PROFILE: UPDATE ----------------------------- */
export const updateMe = async (req, res) => {
  try {
    const body = req.body || {};
    const fields = [];
    const values = [];

    if ("dob" in body) {
      const dob = String(body.dob || "");
      if (dob && !isoDate.test(dob)) return bad(res, "dob must be YYYY-MM-DD");
      body.dob = dob || null;
    }
    if ("gender" in body) {
      const g = String(body.gender || "").toLowerCase();
      if (g && !["male","female","other"].includes(g)) {
        return bad(res, "gender must be one of: male, female, other");
      }
      body.gender = g || null;
    }

    if ("name" in body)    { fields.push(`name=$${fields.length+1}`);      values.push(body.name ?? null); }
    if ("phone" in body)   { fields.push(`phone=$${fields.length+1}`);     values.push(body.phone ?? null); }
    if ("dob" in body)     { fields.push(`dob=$${fields.length+1}::date`); values.push(body.dob); }
    if ("gender" in body)  { fields.push(`gender=$${fields.length+1}`);    values.push(body.gender); }
    if ("address" in body) { fields.push(`address=$${fields.length+1}`);   values.push(body.address ?? null); }

    if (fields.length === 0) return bad(res, "No changes sent");

    const idParamIndex = fields.length + 1;
    const sql = `
      UPDATE public.patients
         SET ${fields.join(", ")}, updated_at=now()
       WHERE id = $${idParamIndex}
   RETURNING id, patient_code, name, email, phone, dob::text AS dob, gender, address, avatar_url, updated_at`;
    values.push(req.user.id);

    const { rows } = await pool.query(sql, values);
    return res.json({ message: "Profile updated", patient: rows[0] });
  } catch (e) {
    return fail(res, e, "updateMe");
  }
};

/* -------------------------- PROFILE: CHANGE PASSWORD ---------------------- */
export const changePassword = async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) return bad(res, "Current and new password required");

  try {
    const { rows } = await pool.query(
      `SELECT id, password FROM public.patients WHERE id = $1`,
      [req.user.id]
    );
    if (rows.length === 0) return notFound(res, "Patient not found");

    const ok = await bcrypt.compare(String(current_password), rows[0].password);
    if (!ok) return bad(res, "Current password is incorrect");

    if (String(new_password).length < 8)
      return bad(res, "New password must be at least 8 characters");

    const hashed = await bcrypt.hash(String(new_password), 10);
    await pool.query(
      `UPDATE public.patients SET password=$1, updated_at=now() WHERE id=$2`,
      [hashed, req.user.id]
    );
    return res.json({ message: "Password changed" });
  } catch (e) {
    return fail(res, e, "changePassword");
  }
};

/* ---------------------------- PROFILE: AVATAR ----------------------------- */
export const updateAvatar = async (req, res) => {
  if (!req.file) return bad(res, "No file uploaded");
  try {
    const relPath = req.file.path.replace(/\\/g, "/");
    await pool.query(
      `UPDATE public.patients SET avatar_url=$1, updated_at=now() WHERE id=$2`,
      [relPath, req.user.id]
    );
    return res.json({ message: "Avatar updated", avatar_url: relPath });
  } catch (e) {
    return fail(res, e, "updateAvatar");
  }
};

/* ---------------------------- PROFILE: DELETE ----------------------------- */
export const deleteMe = async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      `DELETE FROM public.patients WHERE id = $1`,
      [req.user.id]
    );
    if (!rowCount) return notFound(res, "Patient not found");
    return res.json({ message: "Account deleted" });
  } catch (err) {
    return fail(res, err, "deleteMe");
  }
};

/* --------------------------- APPOINTMENTS: LIST MINE ---------------------- */
// GET /api/patients/me/appointments?status=booked|active|completed|cancelled|no_show
// Also accepts comma list e.g. "booked,rescheduled"
/* --------------------------- APPOINTMENTS: LIST MINE ---------------------- */
// GET /api/patients/me/appointments?status=booked,active&doctorId=11&date=YYYY-MM-DD&time=HH:MM
export const listMyAppointments = async (req, res) => {
  const patientId = req.user?.id;
  if (!patientId) return unauth(res);

  // status filter (comma list)
  const allowed = new Set(["booked","active","completed","cancelled","no_show","rescheduled"]);
  const raw = String(req.query.status || "").trim();
  const parts = raw
    ? raw.split(",").map(s => s.trim()).filter(s => allowed.has(s))
    : [];

  // new optional filters
  const doctorId = req.query.doctorId ? Number(req.query.doctorId) : null;
  const date = req.query.date && isISODate(req.query.date) ? String(req.query.date) : null;
  const time = req.query.time && isHHMM(req.query.time) ? String(req.query.time) : null;

  const where = ["a.patient_id = $1"];
  const params = [patientId];
  let i = 2;

  if (parts.length === 1) {
    where.push(`a.status = $${i++}`);
    params.push(parts[0]);
  } else if (parts.length > 1) {
    where.push(`a.status = ANY($${i++}::text[])`);
    params.push(parts);
  }

  if (Number.isFinite(doctorId)) {
    where.push(`a.doctor_id = $${i++}`);
    params.push(doctorId);
  }
  if (date) {
    where.push(`a.date = $${i++}::date`);
    params.push(date);
  }
  if (time) {
    where.push(`to_char(a."time",'HH24:MI') = $${i++}`);
    params.push(time);
  }

  try {
    const { rows } = await pool.query(
      `
      SELECT a.id,
             a.date::text AS date,
             to_char(a."time",'HH24:MI') AS time,
             a.status,
             d.id  AS doctor_id,
             d.name AS doctor_name,
             d.specialization
        FROM appointments a
        JOIN doctors d ON d.id = a.doctor_id
       WHERE ${where.join(" AND ")}
       ORDER BY a.date DESC, a."time" DESC
      `,
      params
    );
    res.json(rows);
  } catch (e) {
    console.error("listMyAppointments error:", e);
    res.status(500).json({ message: "Server error" });
  }
};

/* ---------------------------- APPOINTMENTS: CREATE ----------------------- */
// POST /api/patients/appointments  { doctor_id, date:'YYYY-MM-DD', time:'HH:MM' }
// Reserves the slot atomically (doctor_time_slots.is_booked=true) and inserts appointment.
export const createAppointment = async (req, res) => {
  const patientId = req.user?.id;
  const doctor_id = Number(req.body.doctor_id);
  const date = String(req.body.date || "").trim();
  const timeHHMM = String(req.body.time || "").trim();

  if (!patientId) return res.status(401).json({ message: "Unauthorized" });
  if (!Number.isFinite(doctor_id) || !isoDate.test(date) || !/^\d{2}:\d{2}$/.test(timeHHMM)) {
    return bad(res, "doctor_id, date (YYYY-MM-DD) and time (HH:MM) are required");
  }

    // hard guard: patient can have only one active appointment
  const active = await pool.query(
    `SELECT 1 FROM appointments
      WHERE patient_id = $1 AND doctor_id = $2
        AND status IN ('booked','rescheduled')
      LIMIT 1`,
    [patientId, doctor_id]
    );
  if (active.rowCount) {
    return res.status(409).json({ message: "You already have an active appointment with this doctor. Reschedule or cancel it first." });
  }

  const time = timeHHMM + ":00";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // reserve slot if free
    // reserve slot if free (and not on active hold)
const upd = await client.query(
  `
  UPDATE doctor_time_slots
      SET is_booked = true,
          hold_patient_id = NULL,       -- clear any stale hold
          hold_expires_at = NULL
      WHERE doctor_id = $1
      AND day       = $2::date
      AND start_time= $3::time
      AND COALESCE(is_booked,false) = false
      AND (hold_patient_id IS NULL OR hold_expires_at <= now())  -- NEW: block active holds
      RETURNING id
  `,
  [doctor_id, date, time]
);
if (!upd.rowCount) {
  await client.query("ROLLBACK");
  return res.status(409).json({
    message: "This slot is unavailable (booked or on hold). Please choose another."
  });
}


    const { rows } = await client.query(
      `INSERT INTO appointments (patient_id, doctor_id, date, time, status)
        VALUES ($1, $2, $3, $4, 'booked')
        RETURNING id, patient_id, doctor_id, date::text AS date, to_char(time,'HH24:MI') AS time, status`,
      [patientId, doctor_id, date, time]
    );

    await client.query("COMMIT");
    return res.status(201).json({ message: "Appointment booked", appointment: rows[0] });
  } catch (e) {
    await client.query("ROLLBACK");
    
   // unique constraint → 409 with clear message
    if (e.code === "23505") {
      const c = e.constraint || "";
      if (c.includes("uq_patient_doctor_one_active")) {
      return res.status(409).json({ message: "You already have an active appointment with this doctor. Reschedule or cancel it first." });
      }
      if (c.includes("uq_doctor_date_time_active")) {
        return res.status(409).json({ message: "This doctor already has an appointment at that time." });
      }
    }
      
    console.error("createAppointment", e);
    return res.status(500).json({ message: "Server error" });
  } finally {
    client.release();
  }
};

/* ------------------------ APPOINTMENTS: START RESCHEDULE ------------------ */
// PUT /api/patients/appointments/:id/reschedule-start

export const rescheduleMyAppointment = async (req, res) => {
  const apptId = Number(req.params.id || 0);
  const patientId = req.user?.id;
  const { doctor_id, slot_id } = req.body || {};

  if (!apptId) return res.status(400).json({ message: "Invalid appointment id" });
  if (!slot_id) return res.status(400).json({ message: "slot_id is required for reschedule" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // lock current appointment
    const { rows: apptRows } = await client.query(
      `
      SELECT id, patient_id, doctor_id, date, "time"
      FROM appointments
      WHERE id = $1 AND patient_id = $2
      FOR UPDATE
      `,
      [apptId, patientId]
    );
    if (!apptRows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Appointment not found or not yours" });
    }
    const appt = apptRows[0];

    // same doctor only
    const targetDoctorId = Number(doctor_id ?? appt.doctor_id);
    if (targetDoctorId !== appt.doctor_id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "Reschedule must keep the same doctor" });
    }

    // lock target slot
    const { rows: slotRows } = await client.query(
      `
      SELECT id, doctor_id, day::date AS day, start_time AS time, is_booked ,hold_patient_id, hold_expires_at
      FROM doctor_time_slots
      WHERE id = $1 AND doctor_id = $2
      FOR UPDATE
      `,
      [slot_id, targetDoctorId]
    );
    if (!slotRows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "Slot not found" });
    }
    const target = slotRows[0];

    // no-op if same slot
    if (
      String(target.day) === String(appt.date) &&
      String(target.time).slice(0, 8) === String(appt.time)
    ) {
      await client.query("ROLLBACK");
      return res.json({ updated: false, message: "Already on this slot" });
    }

    // treat held as unavailable
const isHeldActive =
  target.hold_patient_id && target.hold_expires_at && new Date(target.hold_expires_at) > new Date();

    
if (target.is_booked || isHeldActive) {
  await client.query("ROLLBACK");
  return res.status(409).json({
    updated: false,
    reason: "slot_unavailable",
    message: "Requested slot is not available (booked or on hold). Previous booking remains."
  });
}
  
    // book new slot
    await client.query(
  `UPDATE doctor_time_slots
      SET is_booked = true,
          hold_patient_id = NULL,
          hold_expires_at = NULL
    WHERE id = $1`,
  [target.id]
);

    // move appointment to new date/time
    await client.query(
      `
      UPDATE appointments
      SET "date" = $1,
          "time" = $2,
          status = 'booked',
          rescheduled_at = now(),
          reschedule_count = COALESCE(reschedule_count, 0) + 1,
          updated_at = now()
      WHERE id = $3
      `,
      [target.day, target.time, appt.id]
    );

    // free old slot
    await client.query(
      `
      UPDATE doctor_time_slots
      SET is_booked = false
      WHERE doctor_id = $1 AND day = $2::date AND start_time = $3::time
      `,
      [appt.doctor_id, appt.date, appt.time]
    );
    await advanceWaitlist(client, appt.doctor_id, appt.date, appt.time);

    await client.query("COMMIT");
    return res.json({
      updated: true,
      appointment_id: appt.id,
      new_slot: { id: target.id, day: target.day, time: String(target.time).slice(0, 5) }
    });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("reschedule error", e);
    return res.status(500).json({ message: "Server error" });
  } finally {
    client.release();
  }
};

/* ------------------------------ APPOINTMENTS: CANCEL ---------------------- */
// DELETE /api/patients/appointments/:id
// Deletes appointment and frees the slot atomically.
export async function cancelMyAppointment(req, res) {
  const apptId = Number(req.params.id);
  const patientId = req.user.id;
  if (!Number.isFinite(apptId) || apptId <= 0) return bad(res, "Invalid id");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const del = await client.query(
      `DELETE FROM appointments
        WHERE id = $1
          AND patient_id = $2
          AND status IN ('booked','rescheduled')
      RETURNING doctor_id, date, time`,
      [apptId, patientId]
    );
    if (!del.rowCount) {
      await client.query("ROLLBACK");
      return notFound(res, "Appointment not found or not active");
    }
    const a = del.rows[0];

    await client.query(
      `UPDATE doctor_time_slots
          SET is_booked=false
        WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time`,
      [a.doctor_id, a.date, a.time]
    );

    // offer next in waitlist
    await advanceWaitlist(client, a.doctor_id, a.date, a.time);

    await client.query("COMMIT");
    return res.status(204).end();
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("cancelMyAppointment", e);
    return res.status(500).json({ message: "Server error" });
  } finally {
    client.release();
  }
}




/* ---------------------------- APPOINTMENTS: LIST --------------------------- */
// GET /api/patients/appointments/my
export const getMyAppointments = async (req, res) => {
  try {
    const patientId = req.user?.id;
    if (!patientId) return unauth(res);

    const { rows } = await pool.query(
      `SELECT a.id, a.date, a.time, a.status,
              d.name AS doctor_name, d.specialization
         FROM appointments a
         JOIN doctors d ON d.id = a.doctor_id
        WHERE a.patient_id = $1
        ORDER BY a.date DESC, a.time DESC`,
      [patientId]
    );
    return res.json(rows);
  } catch (e) {
    return fail(res, e, "getMyAppointments");
  }
};

