import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../database.js";
import { config } from "../config.js";


/* ------------------------------- Config ------------------------------- */
const TABLE_SLOTS = "doctor_time_slots";


/* ------------------------------- Helpers ------------------------------ */
function badRequest(res, message) { return res.status(400).json({ message }); }
function unauthorized(res, message = "Unauthorized") { return res.status(401).json({ message }); }
function notFound(res, message = "Not found") { return res.status(404).json({ message }); }
function serverError(res, err, label) { console.error(label, err); return res.status(500).json({ message: "Server error" }); }
/* -------------------- Bulk slot helpers (add these) -------------------- */
function onlyISODate(d) {
  const s = String(d || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}
function onlyHHMM(t) {
  const s = String(t || "").trim();
  return /^\d{2}:\d{2}$/.test(s) ? s : "";
}
function uniqSortedHHMM(arr) {
  const set = new Set(arr.map(onlyHHMM).filter(Boolean));
  return [...set].sort();
}

/** Expand { month:"YYYY-MM", weekdays:[1..7] } to concrete YYYY-MM-DD list.
 *  weekdays: 1=Mon .. 7=Sun. If omitted → all days in the month. */
function expandMonthDays(month, weekdays) {
  const m = String(month || "");
  if (!/^\d{4}-\d{2}$/.test(m)) return [];
  const [Y, M] = m.split("-").map(Number);      // e.g., 2025, 11
  const want = Array.isArray(weekdays) && weekdays.length
    ? new Set(weekdays.map(Number).filter(n => n >= 1 && n <= 7))
    : null;

  const days = [];
  // Use UTC to avoid TZ drift
  let d = new Date(Date.UTC(Y, M - 1, 1));
  while (d.getUTCMonth() === M - 1) {
    const dow = d.getUTCDay();         // Sun=0..Sat=6
    const monBased = dow === 0 ? 7 : dow;
    if (!want || want.has(monBased)) {
      days.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

/** Optionally generate a time grid {start:"09:00", end:"17:00", every:30} */
function expandTimeRange(range) {
  if (!range) return [];
  const start = onlyHHMM(range.start);
  const end   = onlyHHMM(range.end);
  const step  = Number(range.every || 0);
  if (!start || !end || !step || step <= 0) return [];

  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  };
  const toHHMM = (mins) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
    };

  const out = [];
  for (let t = toMin(start); t < toMin(end); t += step) {
    out.push(toHHMM(t));
  }
  return out;
}

/** Build the final list of days:
 *  - days[] OR
 *  - month + optional weekdays[] OR
 *  - single day
 */
function resolveDaysFromBody(body) {
  const days = new Set();

  // explicit days[]
  if (Array.isArray(body.days)) {
    body.days.map(onlyISODate).filter(Boolean).forEach((d) => days.add(d));
  }

  // month + weekdays
  if (body.month) {
    const monthDays = expandMonthDays(body.month, body.weekdays);
    monthDays.forEach((d) => days.add(d));
  }

  // legacy/single day
  if (body.day) {
    const d = onlyISODate(body.day);
    if (d) days.add(d);
  }

  return [...days].sort();
}

/* ---------------------- GET all admins (safe fields) ------------------ */
export const getAllAdmins = async (_req, res) => {
  console.log("🔍 getAllAdmins route called");
  try {
    const { rows } = await pool.query(`
      SELECT username, email
      FROM admins
      ORDER BY username ASC
    `);
    return res.json(rows);
  } catch (err) {
    return serverError(res, err, "Error fetching admins:");
  }
};

/* ----------------------------- Admin Login ---------------------------- */
// loginAdmin (replace only the signing bits)


export const loginAdmin = async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) return badRequest(res, "Email and password are required");

  try {
    const normEmail = String(email).trim().toLowerCase();
    const result = await pool.query(
      "SELECT id, email, password FROM admins WHERE LOWER(email) = $1 LIMIT 1",
      [normEmail]
    );
    if (result.rows.length === 0) return unauthorized(res, "Invalid email or password");

    const admin = result.rows[0];
    const isMatch = await bcrypt.compare(String(password), String(admin.password));
    if (!isMatch) return unauthorized(res, "Invalid email or password");

    if (!config.jwtSecret) {
  console.error("JWT_SECRET missing");
  return res.status(500).json({ message: "Server error" });
}
const token = jwt.sign({ id: admin.id, role: "admin" }, config.jwtSecret);

// Optionally return minimal admin info for UI
return res.json({ token, admin: { id: admin.id, email: admin.email } });

  } catch (err) {
    return serverError(res, err, "Login error:");
  }
};


/* --------------- Patients (paged) with small appointment stats -------- */
export const getPatientsPagedWithStats = async (req, res) => {
  try {
    let page  = parseInt(req.query.page ?? "1", 10);
    let limit = parseInt(req.query.limit ?? "10", 10);
    page  = Number.isFinite(page)  && page  > 0 ? page  : 1;
    limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const offset = (page - 1) * limit;

    const { rows } = await pool.query(
      `
      SELECT
        p.id,
        p.name,
        p.email,
        p.created_at,
        p.patient_code,
        COUNT(a.*) FILTER (WHERE a.status IN ('booked','active')) AS booked_count,
        COUNT(a.*) FILTER (WHERE a.status = 'completed')          AS completed_count,
        last_appt.last_doctor_name
      FROM patients p
      LEFT JOIN appointments a ON a.patient_id = p.id
      LEFT JOIN LATERAL (
        SELECT d.name AS last_doctor_name
        FROM appointments a2
        JOIN doctors d ON d.id = a2.doctor_id
        WHERE a2.patient_id = p.id
        ORDER BY a2.date DESC, a2.time DESC, a2.id DESC
        LIMIT 1
      ) last_appt ON TRUE
      GROUP BY p.id, last_appt.last_doctor_name
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT $1 OFFSET $2
      `,
      [limit, offset]
    );

    const { rows: tot } = await pool.query(`SELECT COUNT(*)::int AS c FROM patients`);
    const total = tot[0]?.c ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    if (page > totalPages) {
      return res.json({ patients: [], total, page, limit, totalPages, hasPrev: totalPages > 0 && page > 1, hasNext: false });
    }

    return res.json({ patients: rows, total, page, limit, totalPages, hasPrev: page > 1, hasNext: page < totalPages });
  } catch (err) {
    return serverError(res, err, "Error fetching patients with stats:");
  }
};

/* ------------------------- Un/Approved Doctors ------------------------ */
export const getUnapprovedDoctors = async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, doc_code, name, specialization, email
      FROM doctors
      WHERE is_approved = false
      ORDER BY id DESC
    `);
    return res.json(rows);
  } catch (err) {
    return serverError(res, err, "Error fetching unapproved doctors:");
  }
};

export const approveDoctor = async (req, res) => {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) return badRequest(res, "Invalid doctor id");

  try {
    const { rows } = await pool.query(
      `UPDATE doctors
         SET is_approved = true
       WHERE id = $1 AND is_approved = false
       RETURNING id, doc_code, name, email, is_approved`,
      [doctorId]
    );
    if (!rows.length) return notFound(res, "Doctor not found or already approved");
    return res.json({ message: "Doctor approved successfully", doctor: rows[0] });
  } catch (err) {
    return serverError(res, err, "Error approving doctor:");
  }
};

export const getApprovedDoctors = async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT id, doc_code, name, specialization, email
      FROM doctors
      WHERE is_approved = true
      ORDER BY id DESC
    `);
    return res.json(rows);
  } catch (err) {
    return serverError(res, err, "Error fetching approved doctors:");
  }
};

/* --------------------------- Dashboard Stats -------------------------- */
export const getAdminDashboardStats = async (_req, res) => {
  try {
    const [
      totalDoctorsRes,
      approvedDoctorsRes,
      pendingApprovalsRes,
      totalPatientsRes,
    ] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM doctors"),
      pool.query("SELECT COUNT(*)::int AS count FROM doctors WHERE is_approved = true"),
      pool.query("SELECT COUNT(*)::int AS count FROM doctors WHERE is_approved = false"),
      pool.query("SELECT COUNT(*)::int AS count FROM patients"),
    ]);

    return res.json({
      totalDoctors:       totalDoctorsRes.rows[0].count,
      approvedDoctors:    approvedDoctorsRes.rows[0].count,
      pendingApprovals:   pendingApprovalsRes.rows[0].count,
      totalPatients:      totalPatientsRes.rows[0].count,
    });
  } catch (err) {
    return serverError(res, err, "Error fetching dashboard stats:");
  }
};

/* -------------------- Available days (ADMIN writes) ------------------- */


/* Lists (admin/internal & public helpers) */
export const listDoctorAvailableDates = async (req, res) => {
  try {
    const { doctor_id, day } = req.query;
    const { rows } = await pool.query(
      `
      SELECT id, doctor_id, doc_code, doctor_name, day
      FROM public.v_doctor_available_dates
      WHERE ($1::int  IS NULL OR doctor_id = $1)
        AND ($2::date IS NULL OR day = $2)
      ORDER BY day ASC, doctor_id ASC
      `,
      [doctor_id ?? null, day ?? null]
    );
    res.json(rows);
  } catch (e) {
    console.error("listDoctorAvailableDates", e);
    res.status(500).json({ message: "Server error" });
  }
};



/* ------------------------ Time slots (READ helpers) ------------------- */
// Public-ish helper used elsewhere: times for a specific day
export const getDoctorTimeSlots = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = String(req.query.day || "");

  if (!Number.isFinite(doctorId) || doctorId <= 0) return badRequest(res, "Invalid doctor id");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return badRequest(res, "Invalid day (YYYY-MM-DD)");

  try {
    const { rows } = await pool.query(
      `SELECT to_char(start_time, 'HH24:MI') AS start
         FROM ${TABLE_SLOTS}
        WHERE doctor_id = $1 AND day = $2
        ORDER BY start_time ASC`,
      [doctorId, day]
    );
    return res.json(rows.map((r) => r.start));
  } catch (err) {
    return serverError(res, err, "Error fetching time slots:");
  }
};

/* ----------------------- Slots (ADMIN CRUD API) ----------------------- */
// GET /api/admins/doctor/:id/slots?day=YYYY-MM-DD (day optional → future)
// GET /api/admins/doctor/:id/slots?day=YYYY-MM-DD (day optional → future)
// GET /api/admins/doctor/:id/slots?day=YYYY-MM-DD (day optional → future)
// GET /api/admins/doctor/:id/slots?day=YYYY-MM-DD (day optional → future)
export const listDoctorSlots = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = (req.query.day || "").slice(0, 10);
  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }

  try {
    const params = [doctorId];
    let sql = `
      SELECT
        id,                           -- <-- include id
        doctor_id,
        to_char(day::date, 'YYYY-MM-DD') AS day,
        to_char((start_time)::time, 'HH24:MI') AS start_time,
        to_char((end_time)::time,   'HH24:MI') AS end_time,  -- handy in UI
        capacity,
        COALESCE(is_booked,false) AS is_booked
      FROM ${TABLE_SLOTS}
      WHERE doctor_id = $1
    `;

    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      sql += ` AND day::date = $2::date`;
      params.push(day);
    } else {
      sql += ` AND day::date >= CURRENT_DATE`;
    }

    sql += ` ORDER BY day::date ASC, (start_time)::time ASC`;

    const { rows } = await pool.query(sql, params);
    return res.json(rows);
  } catch (err) {
    console.error("listDoctorSlots", err);
    return res.status(500).json({ message: "Server error" });
  }
};



// PUT /api/admins/doctor/:id/slots   { day:'YYYY-MM-DD', times:['HH:MM',...], capacity?:1 }
// PUT /api/admins/doctor/:id/slots   { day:'YYYY-MM-DD', times:['HH:MM',...], capacity?:1 }
// PUT /api/admins/doctor/:id/slots
// Accepts any of the following bodies:
//  A) { days:["2025-11-03","2025-11-04",...], times:["09:00","09:30"], capacity?:1, replace?:true }
//  B) { month:"2025-11", weekdays:[1,2,3,4,5], times:["09:00","09:30"], capacity?:1, replace?:false }
//  C) { day:"2025-11-03", times:["09:00","09:30"], capacity?:1 }  // legacy
//  D) { days:[...], slot_range:{start:"09:00", end:"17:00", every:30}, capacity?:1, replace?:true }
export const setDoctorSlots = async (req, res) => {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) return badRequest(res, "Invalid doctor id");

   const commit = String(req.body?.commit || "").toLowerCase() === "true";
  if (!commit) return badRequest(res, "Missing commit flag (commit=true).");

  // Resolve days (supports day, days[], or month+weekdays):
  const days = resolveDaysFromBody(req.body);
  // Resolve times: either explicit list or generated from slot_range:
  let times = Array.isArray(req.body.times) ? req.body.times : [];
  if (!times.length && req.body.slot_range) {
    times = expandTimeRange(req.body.slot_range);
  }
  times = uniqSortedHHMM(times);

  const capacity = Number.isFinite(+req.body.capacity) && +req.body.capacity > 0 ? +req.body.capacity : 1;
  const replace  = String(req.body.replace ?? "").toLowerCase() === "true";

  // Guards for your requirements
  if (!times.length) {
    return badRequest(res, "Select at least one time (times[] or slot_range).");
  }
  if (!days.length) {
    return badRequest(res, "Select at least one date (day/days[] or month+weekdays).");
  }

  const client = await pool.connect();
  const perDaySummary = {};

  try {
    await client.query("BEGIN");

    for (const day of days) {
      // Read existing for the day
      const { rows: existingRows } = await client.query(
        `
        SELECT to_char(start_time,'HH24:MI') AS t, COALESCE(is_booked,false) AS is_booked
          FROM ${TABLE_SLOTS}
         WHERE doctor_id=$1 AND day=$2::date
        `,
        [doctorId, day]
      );

      const booked   = new Set(existingRows.filter(r => r.is_booked).map(r => r.t));
      const unbooked = new Set(existingRows.filter(r => !r.is_booked).map(r => r.t));

      const desired  = new Set(times);
      const toInsert = [...desired].filter(t => !unbooked.has(t) && !booked.has(t));
      const toDelete = replace ? [...unbooked].filter(t => !desired.has(t)) : [];

      let deleted = 0;
      if (toDelete.length) {
        const placeholders = toDelete.map((_, i) => `$${i + 3}`).join(",");
        const resp = await client.query(
          `
          DELETE FROM ${TABLE_SLOTS}
           WHERE doctor_id=$1 AND day=$2::date
             AND is_booked=false
             AND to_char(start_time,'HH24:MI') IN (${placeholders})
          `,
          [doctorId, day, ...toDelete]
        );
        deleted = resp.rowCount;
      }

      if (toInsert.length) {
        const params = [doctorId, day];
        let idx = 3;
        const values = toInsert.map((t) => {
          params.push(t, capacity);
          const v = `($1,$2::date,$${idx}::time,($${idx}::time + interval '30 minutes')::time,$${idx+1},false,NULL,NULL)`;
          idx += 2;
          return v;
        });

        // Include hold fields to keep semantics aligned with waitlist/holds
        await client.query(
          `
          INSERT INTO ${TABLE_SLOTS}
            (doctor_id, day, start_time, end_time, capacity, is_booked, hold_patient_id, hold_expires_at)
          VALUES ${values.join(",")}
          ON CONFLICT (doctor_id, day, start_time) DO NOTHING
          `,
          params
        );
      }

      perDaySummary[day] = { inserted: toInsert.length, deleted };
    }

    await client.query("COMMIT");
    const totalDays = Object.keys(perDaySummary).length;
    const inserted = Object.values(perDaySummary).reduce((a,b)=>a + b.inserted, 0);
    const deleted  = Object.values(perDaySummary).reduce((a,b)=>a + b.deleted, 0);

    return res.json({
      message: "Slots saved",
      doctor_id: doctorId,
      total_days: totalDays,
      inserted,
      deleted,
      per_day: perDaySummary
    });
  } catch (err) {
    await client.query("ROLLBACK");
    return serverError(res, err, "setDoctorSlots(bulk)");
  } finally {
    client.release();
  }
};



// DELETE /api/admins/doctor/:id/slots?day=YYYY-MM-DD&time=HH:MM (optional)
// If `time` absent → clear whole day (only unbooked if you have that column)
// DELETE slots: remove cleanup of TABLE_DAYS entirely
export const deleteDoctorSlots = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = String(req.query.day || "").slice(0, 10);
  const time = req.query.time ? String(req.query.time) : null;

  if (!Number.isFinite(doctorId) || doctorId <= 0) return res.status(400).json({ message: "Invalid doctor id" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day))   return res.status(400).json({ message: "Invalid day" });
  if (time && !/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ message: "Invalid time (HH:MM)" });

  try {
    const sql = time
      ? `DELETE FROM ${TABLE_SLOTS}
         WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time AND is_booked=false`
      : `DELETE FROM ${TABLE_SLOTS}
         WHERE doctor_id=$1 AND day=$2::date AND is_booked=false`;
    const params = time ? [doctorId, day, time] : [doctorId, day];
    const r = await pool.query(sql, params);
    return res.json({ ok: true, deleted: r.rowCount });
  } catch (err) {
    console.error("deleteDoctorSlots:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


/* ---------------------------- Public helpers -------------------------- */
// GET /api/public/doctors/:id/days → ["2025-10-18","2025-10-19", ...]
// GET /api/admins/public/doctors/:id/days  → ["2025-10-27", ...]
// Days that have at least one free slot in the future
export async function listDoctorAvailableDays(req, res) {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }
  try {
    const { rows } = await pool.query(
      `
      SELECT to_char(day, 'YYYY-MM-DD') AS day
      FROM ${TABLE_SLOTS}
      WHERE doctor_id = $1
        AND day >= CURRENT_DATE
      GROUP BY day
      HAVING SUM(CASE WHEN COALESCE(is_booked,false) THEN 0 ELSE 1 END) > 0
      ORDER BY day ASC
      `,
      [doctorId]
    );
    res.json(rows.map(r => r.day));
  } catch (err) {
    console.error("listDoctorAvailableDays", err);
    res.status(500).json({ message: "Server error" });
  }
}


// GET /api/public/doctors/:id/slots?day=YYYY-MM-DD → ["09:00","09:30",...]
// controllers/adminController.js
export const listDoctorSlotsForDay = async (req, res) => {
  const doctorId = Number(req.params.id);
  const day = String(req.query.day || "");
  if (!Number.isFinite(doctorId) || doctorId <= 0) return res.status(400).json({ message: "Invalid doctor id" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day))    return res.status(400).json({ message: "Invalid day" });

  try {
    const { rows } = await pool.query(
      `
      SELECT id,
             to_char(start_time, 'HH24:MI') AS start,
             COALESCE(is_booked,false)     AS is_booked
      FROM ${TABLE_SLOTS}
      WHERE doctor_id = $1 AND day = $2::date
      ORDER BY start_time ASC
      `,
      [doctorId, day]
    );
    res.json(rows);
  } catch (err) {
    console.error("listDoctorSlotsForDay:", err);
    res.status(500).json({ message: "Server error" });
  }
};


/* ----------------------- Doctor Activity Logs API --------------------- */
export const getDoctorActivityLogs = async (req, res) => {
  let page = parseInt(req.query.page ?? 1, 10);
  let limit = parseInt(req.query.limit ?? 5, 10);
  const { from, to, doctor, group_by } = req.query;

  page = Number.isFinite(page) && page > 0 ? page : 1;
  limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 5;
  const offset = (page - 1) * limit;

  const filters = [];
  const values = [];
  const countValues = [];
  let i = 1;

  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (from) {
    if (!iso.test(from)) return badRequest(res, "Invalid 'from' date. Use YYYY-MM-DD");
    filters.push(`l.timestamp >= $${i}`);
    values.push(from);
    countValues.push(from);
    i++;
  }
  if (to) {
    if (!iso.test(to)) return badRequest(res, "Invalid 'to' date. Use YYYY-MM-DD");
    filters.push(`l.timestamp < ($${i}::date + INTERVAL '1 day')`);
    values.push(to);
    countValues.push(to);
    i++;
  }

  let docId = null;
  if (doctor && String(doctor).trim() !== "") {
    docId = Number(doctor);
    if (!Number.isFinite(docId) || docId <= 0) return badRequest(res, "Invalid doctor id");
    filters.push(`l.doctor_id = $${i}`);
    values.push(docId);
    countValues.push(docId);
    i++;
  }

  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

  try {
    if (group_by === "doctor_latest" && !docId) {
      const dataSql = `
        SELECT DISTINCT ON (l.doctor_id)
               l.id,
               l.doctor_id,
               d.name AS doctor_name,
               d.doc_code,
               l.action,
               l.timestamp
        FROM doctor_activity_logs l
        JOIN doctors d ON d.id = l.doctor_id
        ${where}
        ORDER BY l.doctor_id, l.timestamp DESC
        LIMIT $${i} OFFSET $${i + 1}
      `;
      const dataVals = [...values, limit, offset];

      const countSql = `
        SELECT COUNT(*)::int AS total FROM (
          SELECT DISTINCT l.doctor_id
          FROM doctor_activity_logs l
          JOIN doctors d ON d.id = l.doctor_id
          ${where}
        ) t
      `;

      const [rowsRes, countRes] = await Promise.all([
        pool.query(dataSql, dataVals),
        pool.query(countSql, countValues),
      ]);

      const total = countRes.rows[0]?.total ?? 0;
      return res.json({
        logs: rowsRes.rows,
        total,
        page,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        limit,
        grouped: true,
      });
    }

    const dataSql = `
      SELECT l.id,
             l.doctor_id,
             d.name AS doctor_name,
             d.doc_code,
             l.action,
             l.timestamp
      FROM doctor_activity_logs l
      JOIN doctors d ON l.doctor_id = d.id
      ${where}
      ORDER BY l.timestamp DESC
      LIMIT $${i} OFFSET $${i + 1}
    `;
    const dataVals = [...values, limit, offset];

    const countSql = `
      SELECT COUNT(*)::int AS total
      FROM doctor_activity_logs l
      JOIN doctors d ON l.doctor_id = d.id
      ${where}
    `;

    const [rowsRes, countRes] = await Promise.all([
      pool.query(dataSql, dataVals),
      pool.query(countSql, countValues),
    ]);

    const total = countRes.rows[0]?.total ?? 0;

    return res.json({
      logs: rowsRes.rows,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      limit,
      grouped: false,
    });
  } catch (err) {
    return serverError(res, err, "Error fetching filtered activity logs:");
  }
};

// controllers/adminController.js
export async function listDoctorSlotDays(req, res) {
  const doctorId = Number(req.params.id);
  if (!Number.isFinite(doctorId) || doctorId <= 0) {
    return res.status(400).json({ message: "Invalid doctor id" });
  }

  try {
    const includePast = String(req.query.include_past || "").toLowerCase();
    const allowPast = includePast === "1" || includePast === "true";
    const { rows } = await pool.query(
      `SELECT DISTINCT to_char(day, 'YYYY-MM-DD') AS day
         FROM ${TABLE_SLOTS}
        WHERE doctor_id = $1
          ${allowPast ? "" : "AND day >= CURRENT_DATE"}
        ORDER BY day ASC`,
      [doctorId]
    );
    res.json(rows.map(r => r.day));
  } catch (err) {
    console.error("listDoctorSlotDays", err);
    res.status(500).json({ message: "Failed to list slot days" });
  }
}


/* ==== Doctor Requests (admin-auth) ==== */

/** GET /api/admins/doctor-requests?status=pending&doctor_id=123 */
export async function listDoctorRequestsAdmin(req, res) {
  try {
    const { status, doctor_id } = req.query;
    const params = [];
    const where = [];

    if (status && status !== "all") {
      params.push(status);
      where.push(`status = $${params.length}`);
    }
    if (doctor_id) {
      params.push(Number(doctor_id));
      where.push(`doctor_id = $${params.length}`);
    }

    const sql = `
      SELECT dr.*, d.name AS doctor_name
      FROM doctor_requests dr
      JOIN doctors d ON d.id = dr.doctor_id
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY dr.created_at DESC
      LIMIT 500
    `;
    const { rows } = await pool.query(sql, params);
    return res.json(rows);
  } catch (e) {
    console.error("listDoctorRequestsAdmin", e);
    return res.status(500).json({ message: "Server error" });
  }
}

export async function approveDoctorRequest(req, res) {
  try {
    const id = Number(req.params.id);
    const note = String(req.body?.note || "");
    if (!id) return res.status(400).json({ message: "Invalid id" });

    const { rows } = await pool.query(
      `UPDATE doctor_requests
       SET status = 'approved', decision_note = $1, decided_at = now()
       WHERE id = $2
       RETURNING *`,
      [note, id]
    );
    if (!rows[0]) return res.status(404).json({ message: "Not found" });
    return res.json(rows[0]);
  } catch (e) {
    console.error("approveDoctorRequest", e);
    return res.status(500).json({ message: "Server error" });
  }
}

export async function rejectDoctorRequest(req, res) {
  try {
    const id = Number(req.params.id);
    const note = String(req.body?.note || "");
    if (!id) return res.status(400).json({ message: "Invalid id" });

    const { rows } = await pool.query(
      `UPDATE doctor_requests
       SET status = 'rejected', decision_note = $1, decided_at = now()
       WHERE id = $2
       RETURNING *`,
      [note, id]
    );
    if (!rows[0]) return res.status(404).json({ message: "Not found" });
    return res.json(rows[0]);
  } catch (e) {
    console.error("rejectDoctorRequest", e);
    return res.status(500).json({ message: "Server error" });
  }
}


