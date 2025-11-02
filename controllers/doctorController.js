/**
 * The doctorController.js file contains functions for registering, logging in, fetching appointments, logging activity, listing doctors, and managing available dates and time slots for doctors.
 * @param res - The `res` parameter in the functions of the doctorController.js file refers to the response object in Express.js. It is used to send a response back to the client making the HTTP request. The response object has methods like `res.status()` to set the HTTP status code, `res.json()`
 * @param m - The `m` parameter in the `bad`, `unauth`, `forbid`, and `fail` functions represents the message that will be sent as a response when there is an error or validation failure in the controller functions. It is used to provide specific error messages to the client based on the
 */
// controllers/doctorController.js
// Full doctor controller: register, login, appointments, activity logging,
// public listing, available-dates and time-slots endpoints.

import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../database.js";
import { advanceWaitlist } from "../services/waitlistServices.js";


/* ------------------------------ helpers ------------------------------ */
const bad = (res, m) => res.status(400).json({ message: m });
const unauth = (res, m = "Unauthorized") => res.status(401).json({ message: m });
const forbid = (res, m = "Forbidden") => res.status(403).json({ message: m });
const fail = (res, e, tag = "Server error") => {
  console.error(tag, e);
  return res.status(500).json({ message: "Server error" });
};

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ==== Doctor Requests (doctor-auth; reads/writes own) ==== */
const ALLOWED_REQUEST_KINDS = new Set(['leave_day','cancel_slots','shift_slots']);
const isPlainObj = (v) => v && typeof v === 'object' && !Array.isArray(v);


/* -------------------------------------------------------------------------- */
/*                           Register Doctor (Pending)                        */
/* -------------------------------------------------------------------------- */
export const registerDoctor = async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim();
  const specialization = String(req.body.specialization || "").trim();
  const password = String(req.body.password || "");

  if (!name || !email || !specialization || !password) {
    return bad(res, "All fields are required");
  }
  if (!emailRegex.test(email)) {
    return bad(res, "Invalid email format");
  }
  if (password.length < 8) {
    return bad(res, "Password must be at least 8 characters");
  }

  try {
    // Check duplicate (case-insensitive)
    const exists = await pool.query(
      "SELECT 1 FROM doctors WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [email]
    );
    if (exists.rows.length > 0) {
      return bad(res, "Doctor already exists");
    }

    const hashed = await bcrypt.hash(password, 10);

    const { rows } = await pool.query(
      `INSERT INTO doctors (name, email, specialization, password, is_approved)
       VALUES ($1, $2, $3, $4, FALSE)
       RETURNING id, doc_code, name, email, specialization, is_approved, created_at`,
      [name, email.toLowerCase(), specialization, hashed]
    );

    return res.status(201).json({
      message: "Registration submitted for approval",
      doctor: rows[0],
    });
  } catch (err) {
    return fail(res, err, "Error registering doctor:");
  }
};

// Accept both old/new names from UI, but write canonical DB names
const CANON_KINDS = new Set(["time_off_day", "cancel_slots", "shift_slots"]);

function toCanonicalKind(k) {
  const map = {
    // UI / legacy → canonical
    leave_day:    "time_off_day",
    day_off:      "time_off_day",
    cancel_slot:  "cancel_slots",
    cancel:       "cancel_slots",
    shift_slot:   "shift_slots",
    shift:        "shift_slots",
    // already-canonical pass-through
    time_off_day: "time_off_day",
    cancel_slots: "cancel_slots",
    shift_slots:  "shift_slots",
  };
  return map[String(k || "").trim()] || "";
}

function hhmmOnly(v) {
  const m = String(v || "").match(/^(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : "";
}


/* -------------------------------------------------------------------------- */
/*                       Login Doctor (Only if approved)                      */
/* -------------------------------------------------------------------------- */
export const loginDoctor = async (req, res) => {
  const rawEmail = String(req.body.email || "");
  const email = rawEmail.trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!email || !password) return bad(res, "Email and password are required");
  if (!process.env.JWT_SECRET) {
    return fail(res, new Error("JWT_SECRET missing"), "Config error:");
  }

  try {
    const result = await pool.query(
       `SELECT id, doc_code, name, email, specialization, password, is_approved
         FROM doctors
        WHERE LOWER(email) = $1
        LIMIT 1`,
      [email]
    );

    if (result.rows.length === 0) {
      return unauth(res, "Invalid email or password");
    }

    const doctor = result.rows[0];

    if (!doctor.is_approved) {
      return forbid(res, "Your registration is still pending approval.");
    }

    const ok = await bcrypt.compare(password, doctor.password);
    if (!ok) return unauth(res, "Invalid email or password");

    const expiresIn =
      process.env.JWT_EXPIRES_DOCTOR ||
      process.env.JWT_EXPIRES ||
      "1d";

    const token = jwt.sign(
      { id: doctor.id, role: "doctor", email: doctor.email },
      process.env.JWT_SECRET,
      { expiresIn }
    );

    // Best-effort activity log (non-blocking)
    pool
      .query("INSERT INTO doctor_activity_logs (doctor_id, action) VALUES ($1, $2)", [
        doctor.id,
        "logged_in",
      ])
      .catch((e) => console.warn("Could not write doctor login activity:", e.message));

    return res.json({
      message: "Login successful!",
      token,
      doctor: {
        id: doctor.id,
        doc_code: doctor.doc_code,
        name: doctor.name,
        email: doctor.email,
        specialization: doctor.specialization,
      },
    });
  } catch (err) {
    return fail(res, err, "Error logging in doctor:");
  }
};

/* -------------------------------------------------------------------------- */
/*                        Get Appointments for a Doctor                       */
/*    GET /api/doctors/:id/appointments?from=&to=&status=&page=&limit=       */
/* -------------------------------------------------------------------------- */
export const getDoctorAppointments = async (req, res) => {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }

  // If a doctor is calling this, make sure they can only read their own list
  if (req.user?.role === "doctor" && Number(req.user.id) !== doctorId) {
    return res.status(403).json({ message: "Forbidden" });
  }

  try {
    // Use only the appointments table (you already store patient_name there)
    const { rows } = await pool.query(
      `
      SELECT
        id,
        patient_id,
        doctor_id,
        date::text           AS date,               -- keep frontend happy (no TZ shifts)
        to_char(time,'HH24:MI') AS time,            -- '12:00'
        status,
        COALESCE(patient_name, '') AS patient_name, -- fall back to empty
        COALESCE(doctor_name,  '') AS doctor_name,
        COALESCE(doc_code,     '') AS doc_code,
        COALESCE(patient_code, '') AS patient_code
      FROM public.appointments
      WHERE doctor_id = $1
      ORDER BY date ASC, time ASC
      `,
      [doctorId]
    );

    return res.json(rows);
  } catch (err) {
    console.error("getDoctorAppointments error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
   
/* -------------------------------------------------------------------------- */
/*                          Log Doctor Activity (JWT)                         */
/*     POST /api/doctors/activity  { action: string }                         */
/* -------------------------------------------------------------------------- */
export const logDoctorActivity = async (req, res) => {
  const doctorId = Number(req.user?.id ?? req.body.doctor_id);
  const action = String(req.body.action || "").trim();

  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return bad(res, "Invalid doctor id");
  }
  if (!action) {
    return bad(res, "action is required");
  }

  try {
    await pool.query(
      "INSERT INTO doctor_activity_logs (doctor_id, action) VALUES ($1, $2)",
      [doctorId, action]
    );
    return res.status(201).json({ message: "Activity logged" });
  } catch (err) {
    return fail(res, err, "Error logging doctor activity:");
  }
};

/* ------------------ Public: list approved + active doctors ----------------- */
/**
 * GET /api/doctors/approved-public?q=
 * Returns array of approved doctors with basic fields for patient listing.
 */
export const listApprovedDoctorsPublic = async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const { rows } = await pool.query(
      `SELECT id, doc_code, name, specialization, email
         FROM doctors
        WHERE is_approved = TRUE
          AND ($1 = '' OR name ILIKE '%'||$1||'%' OR specialization ILIKE '%'||$1||'%')
        ORDER BY name ASC`,
      [q]
    );
    return res.json(rows);
  } catch (err) {
    console.error("listApprovedDoctorsPublic:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* -------------------------------------------------------------------------- */
/* Public: get list of available dates (YYYY-MM-DD) for a doctor              */
/* Sources: doctor_available_dates OR doctor_time_slots (distinct days)       */
/* -------------------------------------------------------------------------- */
export const getDoctorAvailableDates = async (req, res) => {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }

  try {
    const { rows } = await pool.query(
      `
      SELECT DISTINCT to_char(day, 'YYYY-MM-DD') AS day
      FROM (
        SELECT day::date AS day FROM doctor_available_dates WHERE doctor_id = $1
        UNION
        SELECT day::date AS day FROM doctor_time_slots      WHERE doctor_id = $1
      ) t
      ORDER BY day ASC
      `,
      [doctorId]
    );

    // Already strings like "2025-10-16"
    return res.json(rows.map(r => r.day));
  } catch (err) {
    console.error("getDoctorAvailableDates error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* -------------------------------------------------------------------------- */
/* Public: get time slots for a doctor on a specific day                      */
/* GET /api/doctors/:id/time-slots?day=YYYY-MM-DD                             */
/* Returns objects: { id, start_time, end_time, capacity, is_booked }         */
/* -------------------------------------------------------------------------- */

export const getDoctorTimeSlots = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = String(req.query.day || "").slice(0, 10); // YYYY-MM-DD

  if (!Number.isFinite(doctorId) || doctorId <= 0) return bad(res, "Invalid doctor id");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad(res, "Invalid or missing 'day' (YYYY-MM-DD)");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1) clear expired holds for this doctor and day
    const { rows: cleared } = await client.query(
      `UPDATE doctor_time_slots
         SET hold_patient_id = NULL, hold_expires_at = NULL
       WHERE doctor_id = $1 AND day = $2::date
         AND hold_expires_at IS NOT NULL AND hold_expires_at < now()
       RETURNING start_time`,
      [doctorId, day]
    );

    // 2) advance waitlist for any times we just cleared
    for (const r of cleared) {
      await advanceWaitlist(client, doctorId, day, r.start_time);
    }

    // 3) return slots
     const { rows } = await client.query(
  `
  SELECT
    s.id,
    to_char(s.start_time, 'HH24:MI') AS start_time,
    (
      s.is_booked
      OR (s.hold_patient_id IS NOT NULL AND s.hold_expires_at > now())
      OR EXISTS (
            SELECT 1
              FROM waitlist w
             WHERE w.doctor_id = $1
               AND w.day = $2::date
               AND w.start_time = s.start_time
               AND w.status IN ('offered','accepted')
               AND w.offer_expires_at > now()
         )
    ) AS is_booked
  FROM doctor_time_slots s
  WHERE s.doctor_id = $1 AND s.day = $2::date
  ORDER BY s.start_time
  `,
  [doctorId, day]
);


    await client.query("COMMIT");
    return res.json(rows);
  } catch (err) {
    await client.query("ROLLBACK");
    return fail(res, err, "getDoctorTimeSlots");
  } finally {
    client.release();
  }
};

/* ---------------------- Debug: get all time slots for doctor --------------------- */
// GET /api/doctors/:id/debug-all-time-slots

export const debugGetAllTimeSlotsForDoctor = async (req, res) => {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) return res.status(400).json({ message: "Invalid doctor id" });
  try {
    const { rows } = await pool.query(
      `SELECT id, doctor_id, day::text AS day_text, start_time::text AS start_time, end_time::text AS end_time, capacity, is_booked
        FROM doctor_time_slots
        WHERE doctor_id = $1
        ORDER BY day, start_time`,
      [doctorId]
    );
    return res.json(rows);
  } catch (err) {
    console.error("debugGetAllTimeSlotsForDoctor err:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

 // GET /api/doctors/:id/free-times?day=YYYY-MM-DD
export const getDoctorFreeTimes = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = String(req.query.day || "").slice(0, 10);
  if (!Number.isFinite(doctorId) || doctorId <= 0) return bad(res, "Invalid doctor id");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad(res, "Invalid 'day' (YYYY-MM-DD)");

  try {
    const { rows } = await pool.query(
      `SELECT to_char(start_time,'HH24:MI') AS start
FROM doctor_time_slots
WHERE doctor_id=$1
  AND day=$2::date
  AND COALESCE(is_booked,false)=false
  AND (hold_patient_id IS NULL OR hold_expires_at <= now())
ORDER BY start_time
`,
      [doctorId, day]
    );
    return res.json(rows.map(r => r.start));
  } catch (err) {
    return fail(res, err, "getDoctorFreeTimes");
  }
};


/* -------------------------------------------------------------------------- */
/* End of controller                                                           */
/* -------------------------------------------------------------------------- */
console.log("✅ doctorController.js loaded");



/* -------------------------------------------------------------------------- */
/*  Doctor (JWT): list my slots (aggregated counts)                            */
/*  GET /api/doctors/:id/slots?from=YYYY-MM-DD&to=YYYY-MM-DD&only_free=true    */
/*  - Forces doctorId from req.user.id                                         */
/*  - No reliance on is_booked; computes counts from appointments/waitlist     */
/* -------------------------------------------------------------------------- */
export const listMySlots = async (req, res) => {
  const authDoctorId = Number(req.user?.id);
  if (!Number.isFinite(authDoctorId) || authDoctorId <= 0) return unauth(res);

  // Parse filters
  const qFrom = (req.query.from || "").slice(0, 10) || null; // default in SQL: CURRENT_DATE
  const qTo   = (req.query.to || "").slice(0, 10)   || null; // default in SQL: +14 days
  const onlyFree = String(req.query.only_free || "").toLowerCase() === "true";

  try {
    // NOTE: Your appointments table doesn’t use slot_id yet, so we join by (doctor_id, day=date, start_time=time)
    const sql = `
      WITH agg AS (
        SELECT
          s.id AS slot_id,
          s.day,
          s.start_time,
          s.end_time,
          s.capacity,
          s.hold_expires_at,
          COALESCE(
            COUNT(DISTINCT a.id) FILTER (WHERE a.status IN ('booked','rescheduled')),
            0
          ) AS booked_count,
          COALESCE(
            COUNT(DISTINCT w.id) FILTER (WHERE w.status IN ('queued','offered')),
            0
          ) AS waitlist_count
        FROM public.doctor_time_slots s
        LEFT JOIN public.appointments a
               ON a.doctor_id = s.doctor_id
              AND a.date      = s.day
              AND a."time"    = s.start_time
        LEFT JOIN public.waitlist w
               ON w.doctor_id = s.doctor_id
              AND w.day       = s.day
              AND w.start_time= s.start_time
        WHERE s.doctor_id = $1
          AND s.day >= COALESCE($2::date, CURRENT_DATE)
          AND s.day <= COALESCE($3::date, (CURRENT_DATE + INTERVAL '14 days')::date)
        GROUP BY s.id, s.day, s.start_time, s.end_time, s.capacity, s.hold_expires_at
      )
      SELECT
        slot_id,
        day,
        start_time,
        end_time,
        capacity,
        booked_count,
        GREATEST(capacity - booked_count, 0) AS free_count,
        hold_expires_at,
        waitlist_count
      FROM agg
      ${onlyFree ? "WHERE (capacity - booked_count) > 0" : ""}
      ORDER BY day ASC, start_time ASC;
    `;

    const { rows } = await pool.query(sql, [authDoctorId, qFrom, qTo]);
    return res.json(rows);
  } catch (err) {
    return fail(res, err, "listMySlots");
  }
};


function validateRequestShape(kind, payload) {
  // very light validation; tighten later if needed
  if (!isPlainObj(payload)) return "payload must be a JSON object";
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const hhmm = /^\d{2}:\d{2}$/;

  if (kind === 'time_off_day') {
    const f = payload.from, t = payload.to ?? payload.from;
    if (!iso.test(String(f))) return "payload.from must be YYYY-MM-DD";
    if (!iso.test(String(t))) return "payload.to must be YYYY-MM-DD";
  }
  if (kind === 'cancel_slots') {
    if (!Array.isArray(payload.slot_ids) || payload.slot_ids.length === 0)
      return "payload.slot_ids must be a non-empty array";
  }
  if (kind === 'shift_slots') {
    const from = payload.from || {}, to = payload.to || {};
    if (!iso.test(String(from.day)) || !hhmm.test(String(from.start)) || !hhmm.test(String(from.end)))
      return "payload.from must include day/start/end";
    if (!iso.test(String(to.day)) || !hhmm.test(String(to.start)) || !hhmm.test(String(to.end)))
      return "payload.to must include day/start/end";
  }
  return null;
}

function hhmm(s) {
  if (!s) return "";
  const m = String(s).match(/^(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : "";
}

/** POST /api/doctors/me/requests  { kind, payload, reason } */
export async function createMyRequest(req, res) {
  try {
    const doctorId = Number(req.user?.id);
    if (!doctorId) return res.status(401).json({ message: "Unauthorized" });

    const rawKind = req.body?.kind;
    const kind = toCanonicalKind(rawKind);
    if (!CANON_KINDS.has(kind)) {
      return res.status(400).json({ message: "invalid kind" });
    }

    const payload = req.body?.payload || {};
    const reason  = String(req.body?.reason || "").trim();

    let norm = {};
    if (kind === "time_off_day") {
      const day = String(payload.day || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        return res.status(400).json({ message: "day is required (YYYY-MM-DD)" });
      }
      norm = { day };
    } else if (kind === "cancel_slots") {
      const slot_id    = Number(payload.slot_id || 0);
      const day        = String(payload.day || "").slice(0, 10);
      const start_time = hhmmOnly(payload.start_time);
      const end_time   = hhmmOnly(payload.end_time);
      if (!slot_id || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !start_time || !end_time) {
        return res.status(400).json({ message: "slot_id, day, start_time, end_time are required" });
      }
      norm = { slot_id, day, start_time, end_time };
    } else if (kind === "shift_slots") {
      const slot_id = Number(payload.slot_id || 0);
      const day     = String(payload.day || "").slice(0, 10);
      const from    = hhmmOnly(payload.from);
      const to      = hhmmOnly(payload.to);
      if (!slot_id || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !from || !to) {
        return res.status(400).json({ message: "slot_id, day, from, to are required" });
      }
      norm = { slot_id, day, from, to };
    }

    const { rows } = await pool.query(
      `INSERT INTO doctor_requests (doctor_id, kind, payload, reason, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING *`,
      [doctorId, kind, norm, reason]
    );

    return res.json(rows[0]);
  } catch (e) {
    console.error("createMyRequest", e);
    return res.status(500).json({ message: "Server error" });
  }
}

export async function listMyRequests(req, res) {
  try {
    const doctorId = Number(req.user?.id);
    if (!doctorId) return res.status(401).json({ message: "Unauthorized" });

    const { rows } = await pool.query(
      `SELECT * FROM doctor_requests
       WHERE doctor_id = $1
       ORDER BY created_at DESC
       LIMIT 200`,
      [doctorId]
    );
    return res.json(rows);
  } catch (e) {
    console.error("listMyRequests", e);
    return res.status(500).json({ message: "Server error" });
  }
}

/** GET /api/doctors/me/requests/:id */
export const getMyRequest = async (req, res) => {
  const doctorId = Number(req.user?.id);
  const id = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) return unauth(res);
  if (!Number.isFinite(id) || id <= 0) return bad(res, "Invalid id");

  try {
    const { rows } = await pool.query(
      `SELECT * FROM doctor_requests WHERE id = $1 AND doctor_id = $2`,
      [id, doctorId]
    );
    if (!rows.length) return notFound(res, "Request not found");
    return res.json(rows[0]);
  } catch (e) {
    return fail(res, e, "getMyRequest");
  }
};
