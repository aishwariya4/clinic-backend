// controllers/adminPatientsController.js

import pool from "../database.js";

const bad = (res, m) => res.status(400).json({ message: m });
const notFound = (res, m = "Not found") => res.status(404).json({ message: m });
const fail = (res, e, tag) => { console.error(tag, e); return res.status(500).json({ message: "Server error" }); };


const ALLOWED = ["booked", "rescheduled", "completed", "no_show"];
const ACTIVE = ["booked", "rescheduled"];
/**
 * GET /api/admins/patients?page=&limit=
 * Returns patients with:
 *  - booked_count (booked+active)
 *  - completed_count
 *  - last_doctor_name (from most recent appointment)
 */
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

    // total count (no filters on this endpoint)
    const { rows: tot } = await pool.query(`SELECT COUNT(*)::int AS c FROM patients`);
    const total = tot[0]?.c ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    // if page > totalPages (e.g., after deletions), return empty list but correct meta
    if (page > totalPages) {
      return res.json({
        patients: [],
        total, page, limit, totalPages,
        hasPrev: totalPages > 0 && page > 1,
        hasNext: false,
      });
    }

    return res.json({
      patients: rows,
      total,
      page,
      limit,
      totalPages,
      hasPrev: page > 1,
      hasNext: page < totalPages,
    });
  } catch (e) { return fail(res, e, "getPatientsPagedWithStats"); }
};

/** GET /api/admins/patients?search=&from=&to=&status=&page=&limit= */
export const listPatients = async (req, res) => {
  try {
    let page  = parseInt(req.query.page ?? "1", 10);
    let limit = parseInt(req.query.limit ?? "10", 10);
    const { search, from, to, status } = req.query;

    page  = Number.isFinite(page)  && page  > 0 ? page  : 1;
    limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    const offset = (page - 1) * limit;

    const filters = [];
    const vals = [];
    const valsCount = [];
    let i = 1;

    // Case-insensitive search on name/email/phone/patient_code
    if (search && search.trim()) {
      filters.push(`(p.name ILIKE $${i} OR p.email ILIKE $${i} OR p.phone ILIKE $${i} OR p.patient_code ILIKE $${i})`);
      const needle = `%${search.trim()}%`;
      vals.push(needle); valsCount.push(needle); i++;
    }

    // Status filter
    if (status && ["active","suspended"].includes(status)) {
      filters.push(status === "active" ? "p.is_active = true" : "p.is_active = false");
    }

    // Date filters on created_at (support one-sided)
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (from) {
      if (!iso.test(from)) return bad(res, "Invalid 'from' date. Use YYYY-MM-DD");
      filters.push(`p.created_at >= $${i}`); vals.push(from); valsCount.push(from); i++;
    }
    if (to) {
      if (!iso.test(to)) return bad(res, "Invalid 'to' date. Use YYYY-MM-DD");
      filters.push(`p.created_at < ($${i}::date + INTERVAL '1 day')`); vals.push(to); valsCount.push(to); i++;
    }

    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

    const dataSql = `
      SELECT p.id, p.patient_code, p.name, p.email, p.phone, p.created_at, p.updated_at,
             CASE WHEN p.is_active THEN 'active' ELSE 'suspended' END AS status
      FROM patients p
      ${where}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT $${i} OFFSET $${i + 1}
    `;
    const countSql = `SELECT COUNT(*)::int AS total FROM patients p ${where}`;

    const [rowsRes, countRes] = await Promise.all([
      pool.query(dataSql, [...vals, limit, offset]),
      pool.query(countSql, valsCount),
    ]);

    const total = countRes.rows[0]?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    // Protect against page overflow after filters change
    if (page > totalPages) {
      return res.json({
        patients: [],
        total, page, limit, totalPages,
        hasPrev: totalPages > 0 && page > 1,
        hasNext: false,
      });
    }

    return res.json({
      patients: rowsRes.rows,
      total,
      page,
      limit,
      totalPages,
      hasPrev: page > 1,
      hasNext: page < totalPages,
    });
  } catch (e) { return fail(res, e, "listPatients"); }
};

/** GET /api/admins/patients/:id */
export const getPatient = async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return bad(res, "Invalid patient id");
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.patient_code, p.name, p.email, p.phone, p.created_at, p.updated_at,
              CASE WHEN p.is_active THEN 'active' ELSE 'suspended' END AS status
       FROM patients p WHERE p.id = $1`,
      [id]
    );
    if (!rows.length) return notFound(res, "Patient not found");
    res.json(rows[0]);
  } catch (e) { return fail(res, e, "getPatient"); }
};

/** PUT /api/admins/patients/:id/status { status: "active" | "suspended" } */
export const setPatientStatus = async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body ?? {};
  if (!Number.isFinite(id) || id <= 0) return bad(res, "Invalid patient id");
  if (!["active","suspended"].includes(status)) return bad(res, "Invalid status");

  try {
    const { rowCount } = await pool.query(
      "UPDATE patients SET is_active = $1, updated_at = now() WHERE id = $2",
      [status === "active", id]
    );
    if (!rowCount) return notFound(res, "Patient not found");

    await pool.query(
      `INSERT INTO patient_activity_logs (patient_id, action, meta)
       VALUES ($1, 'status_change', json_build_object('to',$2))`,
      [id, status]
    );

    res.json({ message: "Status updated", status });
  } catch (e) { return fail(res, e, "setPatientStatus"); }
};


/** GET /api/admins/patients/:id/export */
export const exportPatientData = async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return bad(res, "Invalid patient id");
  try {
    const [p, appts] = await Promise.all([
      pool.query(
        `SELECT id, patient_code, name, email, phone, created_at,
                CASE WHEN is_active THEN 'active' ELSE 'suspended' END AS status
         FROM patients WHERE id = $1`,
        [id]
      ),
      pool.query(
        `SELECT id, doctor_id, date::text AS date, to_char("time",'HH24:MI') AS time, status
         FROM appointments WHERE patient_id = $1
         ORDER BY date DESC, time DESC, id DESC`,
        [id]
      ),
    ]);
    if (!p.rows.length) return notFound(res, "Patient not found");

    await pool.query(
      `INSERT INTO patient_activity_logs (patient_id, action)
       VALUES ($1, 'export_generated')`,
      [id]
    );

    res.json({ patient: p.rows[0], appointments: appts.rows });
  } catch (e) { return fail(res, e, "exportPatientData"); }
};

/** GET /api/admins/patients/:id/appointments?from=&to=&status=booked|completed|cancelled|no_show */
export const listPatientAppointments = async (req, res) => {
  const patientId = Number(req.params.id || req.query.patient_id);
  if (!Number.isFinite(patientId) || patientId <= 0) {
    return res.status(400).json({ message: "Invalid patient id" });
  }

  // pagination
  let page = parseInt(req.query.page ?? 1, 10);
  let limit = parseInt(req.query.limit ?? 20, 10);
  page = Number.isFinite(page) && page > 0 ? page : 1;
  limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 20;
  const offset = (page - 1) * limit;

  const { from, to, status } = req.query;
  const iso = /^\d{4}-\d{2}-\d{2}$/;

  // Build WHERE
  const filters = ["a.patient_id = $1"];
  const vals = [patientId];
  const countVals = [patientId];
  let i = 2;

  // filter by date range using a.date (DATE)
  if (from) {
    if (!iso.test(from)) return res.status(400).json({ message: "Invalid 'from' date. Use YYYY-MM-DD" });
    filters.push(`a.date >= $${i}`); vals.push(from); countVals.push(from); i++;
  }
  if (to) {
    if (!iso.test(to)) return res.status(400).json({ message: "Invalid 'to' date. Use YYYY-MM-DD" });
    filters.push(`a.date < ($${i}::date + INTERVAL '1 day')`); vals.push(to); countVals.push(to); i++;
  }

  // optional status filter (booked/completed/cancelled/no_show etc.)
  if (status && typeof status === "string") {
    filters.push(`a.status = $${i}`); vals.push(status); countVals.push(status); i++;
  }

  const where = `WHERE ${filters.join(" AND ")}`;

  try {
    const dataSql = `
      SELECT
        a.id,
        a.patient_id,
        a.doctor_id,
        a.date,                 -- DATE
        a.time,                 -- TIME WITHOUT TIME ZONE
        a.status,
        p.name  AS patient_name,
        p.patient_code,
        d.name  AS doctor_name,
        d.doc_code
      FROM appointments a
      JOIN patients p ON p.id = a.patient_id
      JOIN doctors  d ON d.id = a.doctor_id
      ${where}
      ORDER BY a.date DESC, a.time DESC, a.id DESC
      LIMIT $${i} OFFSET $${i + 1}
    `;
    const countSql = `
      SELECT COUNT(*)::int AS total
      FROM appointments a
      JOIN patients p ON p.id = a.patient_id
      JOIN doctors  d ON d.id = a.doctor_id
      ${where}
    `;

    const [dataRes, countRes] = await Promise.all([
      pool.query(dataSql, [...vals, limit, offset]),
      pool.query(countSql, countVals),
    ]);

    const total = countRes.rows[0]?.total ?? 0;

    // Return a stable shape for the UI (your modal normalizes anyway)
    return res.json({
      appointments: dataRes.rows,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      limit,
    });
  } catch (err) {
    console.error("listPatientAppointments error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// controllers/adminPatientsController.js
export const listPatientWaitlist = async (req, res) => {
  const patientId = Number(req.params.id || req.query.patient_id);
  if (!Number.isFinite(patientId) || patientId <= 0) {
    return bad(res, "Invalid patient id");
  }

  try {
    const { rows } = await pool.query(
      `
      SELECT
        w.id,
        w.patient_id,
        w.doctor_id,
        to_char(w.day, 'YYYY-MM-DD') AS date,
        to_char(w.start_time, 'HH24:MI') AS time,
        w.status,                      -- queued|offered|accepted|declined|cancelled|expired
        w.queued_at,
        w.offered_at,
        w.offer_expires_at,
        w.notified_at,
        COALESCE(w.patient_name, p.name)  AS patient_name,
        COALESCE(w.doctor_name,  d.name)  AS doctor_name,
        d.doc_code,
        /* ✅ mark as booked if this patient finally owns that exact slot at any time */
        EXISTS (
          SELECT 1
            FROM appointments a
           WHERE a.patient_id = w.patient_id
             AND a.doctor_id  = w.doctor_id
             AND a.date       = w.day
             AND a.time       = w.start_time
             AND a.status IN ('booked','rescheduled','completed','no_show')
        ) AS got_booked
      FROM waitlist w
      JOIN patients p ON p.id = w.patient_id
      JOIN doctors  d ON d.id = w.doctor_id
      WHERE w.patient_id = $1
      ORDER BY w.day DESC, w.start_time DESC, w.queued_at DESC
      `,
      [patientId]
    );

    return res.json({ waitlist: rows, total: rows.length });
  } catch (e) {
    return fail(res, e, "listPatientWaitlist");
  }
};
