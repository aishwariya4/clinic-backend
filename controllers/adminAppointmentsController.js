// controllers/adminAppointmentsController.js
import pool from "../database.js";

const bad   = (res, m) => res.status(400).json({ message: m });
const notf  = (res, m="Not found") => res.status(404).json({ message: m });
const fail  = (res, e, tag) => { console.error(tag, e); return res.status(500).json({ message: "Server error" }); };
const ISO   = /^\d{4}-\d{2}-\d{2}$/;
const HHMM  = /^\d{2}:\d{2}$/;

// GET /api/admins/appointments?doctor_id=&patient_id=&from=&to=&status=&page=&limit=
export async function listAppointments(req, res) {
  try {
    let page = parseInt(req.query.page ?? 1, 10);
    let limit = parseInt(req.query.limit ?? 20, 10);
    page = Number.isFinite(page) && page > 0 ? page : 1;
    limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 20;
    const offset = (page - 1) * limit;

    const { doctor_id, patient_id, from, to, status } = req.query;
    const where = [];
    const vals = [];
    const countVals = [];
    let i = 1;

    if (doctor_id && Number.isFinite(+doctor_id)) { where.push(`a.doctor_id = $${i}`); vals.push(+doctor_id); countVals.push(+doctor_id); i++; }
    if (patient_id && Number.isFinite(+patient_id)) { where.push(`a.patient_id = $${i}`); vals.push(+patient_id); countVals.push(+patient_id); i++; }
    if (from) { if (!ISO.test(from)) return bad(res, "from must be YYYY-MM-DD"); where.push(`a.date >= $${i}`); vals.push(from); countVals.push(from); i++; }
    if (to)   { if (!ISO.test(to))   return bad(res, "to must be YYYY-MM-DD");   where.push(`a.date < ($${i}::date + INTERVAL '1 day')`); vals.push(to); countVals.push(to); i++; }
    if (status && ["booked","rescheduled","completed","no_show"].includes(status)) {
      where.push(`a.status = $${i}`); vals.push(status); countVals.push(status); i++;
    }

    const W = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const dataSql = `
      SELECT a.id, a.date, a.time, a.status,
             a.patient_id, p.name AS patient_name, p.patient_code,
             a.doctor_id, d.name AS doctor_name, d.doc_code
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        JOIN doctors  d ON d.id = a.doctor_id
       ${W}
       ORDER BY a.date DESC, a.time DESC, a.id DESC
       LIMIT $${i} OFFSET $${i+1}`;
    const countSql = `SELECT COUNT(*)::int AS total
                        FROM appointments a
                        JOIN patients p ON p.id = a.patient_id
                        JOIN doctors  d ON d.id = a.doctor_id
                       ${W}`;
    const [data, cnt] = await Promise.all([
      pool.query(dataSql, [...vals, limit, offset]),
      pool.query(countSql, countVals),
    ]);
    const total = cnt.rows[0]?.total ?? 0;
    res.json({ appointments: data.rows, total, page, totalPages: Math.max(1, Math.ceil(total/limit)), limit });
  } catch (e) { return fail(res, e, "listAppointments"); }
}

// POST /api/admins/appointments  { patient_id, doctor_id, date:'YYYY-MM-DD', time:'HH:MM' }
export async function createAppointmentAdmin(req, res) {
  const patient_id = Number(req.body.patient_id);
  const doctor_id  = Number(req.body.doctor_id);
  const date  = String(req.body.date || "");
  const time0 = String(req.body.time || "");
  if (!Number.isFinite(patient_id) || !Number.isFinite(doctor_id) || !ISO.test(date) || !HHMM.test(time0)) {
    return bad(res, "patient_id, doctor_id, date (YYYY-MM-DD), time (HH:MM) required");
  }
  const time = time0 + ":00";

  try {
    const { rows } = await pool.query(
      `INSERT INTO appointments (patient_id, doctor_id, date, "time", status)
       VALUES ($1, $2, $3, $4, 'booked')
       RETURNING id, patient_id, doctor_id, date, "time", status`,
      [patient_id, doctor_id, date, time]
    );
    return res.status(201).json({ message: "Appointment booked", appointment: rows[0] });
  } catch (e) {
    if (e.code === "23505" && e.constraint === "uq_doctor_date_time_active")
      return res.status(409).json({ message: "Slot already booked" });
    if ((e.message || "").includes("DAILY_CAP"))
      return res.status(409).json({ message: "Daily capacity reached for this doctor" });
    return fail(res, e, "createAppointmentAdmin");
  }
}

// PUT /api/admins/appointments/:id/reschedule { date:'YYYY-MM-DD', time:'HH:MM' }
export async function rescheduleAppointmentAdmin(req, res) {
  const id = Number(req.params.id);
  const date  = String(req.body.date || "");
  const time0 = String(req.body.time || "");
  if (!Number.isFinite(id) || !ISO.test(date) || !HHMM.test(time0)) return bad(res, "Invalid id/date/time");
  const time = time0 + ":00";

  try {
    const { rows } = await pool.query(
      `UPDATE appointments
          SET date=$1, "time"=$2,
              status='rescheduled',
              rescheduled_at=now(),
              reschedule_count = reschedule_count + 1
        WHERE id=$3 AND status IN ('booked','rescheduled')
    RETURNING id, patient_id, doctor_id, date, "time", status`,
      [date, time, id]
    );
    if (!rows.length) return notf(res, "Appointment not found or not active");
    return res.json({ message: "Rescheduled", appointment: rows[0] });
  } catch (e) {
    if (e.code === "23505" && e.constraint === "uq_doctor_date_time_active")
      return res.status(409).json({ message: "New slot already booked" });
    if ((e.message || "").includes("DAILY_CAP"))
      return res.status(409).json({ message: "Daily capacity reached for this doctor" });
    return fail(res, e, "rescheduleAppointmentAdmin");
  }
}

// PUT /api/admins/appointments/:id/status { status:'completed'|'no_show' }
export async function setAppointmentStatusAdmin(req, res) {
  const id = Number(req.params.id);
  const status = String(req.body.status || "");
  if (!Number.isFinite(id)) return bad(res, "Invalid id");
  if (!["completed","no_show"].includes(status)) return bad(res, "status must be completed or no_show");

  const setCols =
    status === "completed"
      ? `status='completed', completed_at=now()`
      : `status='no_show'`;

  try {
    const { rows } = await pool.query(
      `UPDATE appointments SET ${setCols} WHERE id=$1
       RETURNING id, patient_id, doctor_id, date, "time", status`,
      [id]
    );
    if (!rows.length) return notf(res);
    res.json({ message: "Status updated", appointment: rows[0] });
  } catch (e) { return fail(res, e, "setAppointmentStatusAdmin"); }
}

// DELETE /api/admins/appointments/:id
export async function deleteAppointmentAdmin(req, res) {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return bad(res, "Invalid id");
  try {
    const { rowCount } = await pool.query(`DELETE FROM appointments WHERE id=$1`, [id]);
    if (!rowCount) return notf(res);
    res.status(204).end();
  } catch (e) { return fail(res, e, "deleteAppointmentAdmin"); }
}
