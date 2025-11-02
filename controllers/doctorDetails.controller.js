// controllers/doctorDetails.controller.js
// controllers/doctorDetails.controller.js
import pool from "../database.js";

// At top (near other helpers)
const ALLOWED_CONDITION_TYPES = new Set(["medical", "family", "allergy"]);
const ALLOWED_CONDITION_STATUSES = new Set(["active", "resolved", "unknown"]);

// ---- input normalizers (defensive) ----
const emptyToNull = (v) =>
  v === undefined || v === null ? null : (typeof v === "string" && v.trim() === "" ? null : v);

const parseDateOrNull = (v) => {
  const s = typeof v === "string" ? v.trim() : v;
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const parseBoolOrNull = (v) => {
  if (typeof v === "boolean") return v;
  const s = typeof v === "string" ? v.trim().toLowerCase() : v;
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  return null;
};



const fail = (res, e, tag = "Server error") => { console.error(tag, e); return res.status(500).json({ message: "Server error" }); };
async function patientIdFromCode(code) {
  const { rows } = await pool.query(
    "SELECT id FROM patients WHERE patient_code = $1",
    [code]
  );
  return rows[0]?.id || null;
}

async function assertDoctorOwnsAppointment(doctorId, appointmentId) {
  const { rows } = await pool.query(
    "SELECT 1 FROM appointments WHERE id=$1 AND doctor_id=$2 LIMIT 1",
    [appointmentId, doctorId]
  );
  return rows.length === 1;
}

// ✅ DEMOGRAPHICS FROM `patients` ONLY + top-level aliases for appt/patient
export async function getAppointmentDetails(req, res) {
  try {
    const doctorId = req.user?.id || req.doctorId; 
    const appointmentId = Number(req.params.id);
    if (!appointmentId) return res.status(400).json({ message: "Bad appointment id" });
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId))) return res.status(404).json({ message: "Not found" });

    const sql = `
      WITH ap AS (
        SELECT *
        FROM appointments
        WHERE id = $1
      )
      SELECT
        -- appointment (header)
        ap.id   AS appointment_id,
        ap.date AS appt_date,
        ap.time AS appt_time,
        ap.status AS appt_status,

        -- patients table is the source of truth for demographics:
        p.id            AS patient_id,
        p.patient_code  AS patient_code,
        p.name          AS patient_name,
        p.gender        AS patient_gender,
        p.dob           AS patient_dob,
        p.phone         AS patient_phone,
        p.address       AS patient_address,

        -- keep full patient snapshot just in case you need more later
        to_jsonb(p)     AS patient,

        -- clinical sections
        to_jsonb(ce.*) AS encounter,
        COALESCE(jsonb_agg(DISTINCT pc.*) FILTER (WHERE pc.id IS NOT NULL), '[]'::jsonb) AS conditions,
        COALESCE(jsonb_agg(DISTINCT pm.*) FILTER (WHERE pm.id IS NOT NULL), '[]'::jsonb) AS medications,
        COALESCE(jsonb_agg(DISTINCT dr.*) FILTER (WHERE dr.id IS NOT NULL), '[]'::jsonb) AS diagnostics,
        COALESCE(jsonb_agg(DISTINCT cp.*) FILTER (WHERE cp.id IS NOT NULL), '[]'::jsonb) AS care_plans
      FROM ap
      JOIN patients p ON p.id = ap.patient_id
      LEFT JOIN clinical_encounters ce ON ce.appointment_id = ap.id
      LEFT JOIN patient_conditions  pc ON pc.patient_id  = ap.patient_id
      LEFT JOIN patient_medications pm ON pm.patient_id  = ap.patient_id
      LEFT JOIN diagnostic_results  dr ON dr.patient_id  = ap.patient_id
      LEFT JOIN care_plans         cp ON cp.patient_id  = ap.patient_id
      GROUP BY ap.id, ap.date, ap.time, ap.status, p.id, ce.*;
    `;
    const { rows } = await pool.query(sql, [appointmentId]);
    return res.json(rows[0] ?? null);
  } catch (e) {
    return fail(res, e, "getAppointmentDetails");
  }
}


// PUT /api/doctors/appointments/:id/encounter
export async function upsertEncounter(req, res) {
  try {
    const doctorId = req.doctorId;
    const appointmentId = Number(req.params.id);
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId))) return res.status(404).json({ message: "Not found" });

    const ap = await pool.query("SELECT patient_id FROM appointments WHERE id=$1", [appointmentId]);
    const patientId = ap.rows[0]?.patient_id;
    if (!patientId) return res.status(404).json({ message: "Appointment not found" });

    const {
      bp_systolic, bp_diastolic, heart_rate, respiratory_rate, temperature_c,
      spo2_percent, height_cm, weight_kg, bmi, progress_notes
    } = req.body;

    const sql = `
      INSERT INTO clinical_encounters
        (appointment_id, patient_id, doctor_id, bp_systolic, bp_diastolic, heart_rate, respiratory_rate,
         temperature_c, spo2_percent, height_cm, weight_kg, bmi, progress_notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (appointment_id) DO UPDATE SET
        bp_systolic=EXCLUDED.bp_systolic, bp_diastolic=EXCLUDED.bp_diastolic,
        heart_rate=EXCLUDED.heart_rate, respiratory_rate=EXCLUDED.respiratory_rate,
        temperature_c=EXCLUDED.temperature_c, spo2_percent=EXCLUDED.spo2_percent,
        height_cm=EXCLUDED.height_cm, weight_kg=EXCLUDED.weight_kg, bmi=EXCLUDED.bmi,
        progress_notes=EXCLUDED.progress_notes, updated_at=now()
      RETURNING *;
    `;
    const params = [
      appointmentId, patientId, doctorId,
      bp_systolic ?? null, bp_diastolic ?? null, heart_rate ?? null, respiratory_rate ?? null,
      temperature_c ?? null, spo2_percent ?? null, height_cm ?? null, weight_kg ?? null, bmi ?? null,
      (progress_notes ?? "").toString()
    ];
    const { rows } = await pool.query(sql, params);
    return res.json(rows[0]);
  } catch (e) {
    return fail(res, e, "upsertEncounter");
  }
}

// POST /api/doctors/appointments/:id/conditions
// POST /api/doctors/appointments/:id/conditions
export async function addCondition(req, res) {
  try {
    const doctorId = req.doctorId;
    const appointmentId = Number(req.params.id);
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId)))
      return res.status(404).json({ message: "Not found" });

    const ap = await pool.query("SELECT patient_id FROM appointments WHERE id=$1", [appointmentId]);
    const patientId = ap.rows[0]?.patient_id;
    if (!patientId) return res.status(404).json({ message: "Appointment not found" });

    let { condition_type, name, details, onset_date, status, reaction, severity } = req.body;

    // normalize inputs
    condition_type = String(condition_type || "").trim().toLowerCase();
    status = String(status || "").trim().toLowerCase() || "active";
    details = emptyToNull(details);
    onset_date = parseDateOrNull(onset_date);
    reaction = emptyToNull(reaction);
    severity = emptyToNull(severity);

    // validate against allowed set (prevents DB CHECK errors)
    if (!ALLOWED_CONDITION_TYPES.has(condition_type)) {
      return res.status(422).json({
        message: "condition_type must be one of: medical | family | allergy",
      });
    }
    if (!ALLOWED_CONDITION_STATUSES.has(status)) {
      return res.status(422).json({
        message: "status must be one of: active | resolved | unknown",
      });
    }

    const sql = `
      INSERT INTO patient_conditions
        (patient_id, doctor_id, appointment_id, condition_type, name, details, onset_date, status, reaction, severity)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      RETURNING *;
    `;
    const { rows } = await pool.query(sql, [
      patientId, doctorId, appointmentId, condition_type, name,
      details, onset_date, status, reaction, severity
    ]);
    return res.status(201).json(rows[0]);
  } catch (e) {
    return fail(res, e, "addCondition");
  }
}


// POST /api/doctors/appointments/:id/medications
export async function addMedication(req, res) {
  try {
    const doctorId = req.doctorId;
    const appointmentId = Number(req.params.id);
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId))) return res.status(404).json({ message: "Not found" });

    const ap = await pool.query("SELECT patient_id FROM appointments WHERE id=$1", [appointmentId]);
    const patientId = ap.rows[0]?.patient_id; if (!patientId) return res.status(404).json({ message: "Appointment not found" });

    const { drug_name, form, strength, dosage, frequency, route, indication, start_date, end_date, status, notes } = req.body;
    const sql = `
      INSERT INTO patient_medications
        (patient_id, doctor_id, appointment_id, drug_name, form, strength, dosage, frequency, route,
         indication, start_date, end_date, status, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      RETURNING *;
    `;
    const { rows } = await pool.query(sql, [
      patientId, doctorId, appointmentId, drug_name,
      form ?? null, strength ?? null, dosage ?? null, frequency ?? null, route ?? null,
      indication ?? null, start_date ?? null, end_date ?? null, status ?? 'active', notes ?? null
    ]);
    return res.status(201).json(rows[0]);
  } catch (e) {
    return fail(res, e, "addMedication");
  }
}

// POST /api/doctors/appointments/:id/diagnostics
// POST /api/doctors/appointments/:id/diagnostics
export async function addDiagnostic(req, res) {
  try {
    const doctorId = req.doctorId;
    const appointmentId = Number(req.params.id);
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId))) return res.status(404).json({ message: "Not found" });

   // change the appointment query to fetch the date too
const ap = await pool.query("SELECT patient_id, date FROM appointments WHERE id=$1", [appointmentId]);
const patientId = ap.rows[0]?.patient_id;
const apptDate  = ap.rows[0]?.date; // likely 'YYYY-MM-DD' from pg for DATE columns
if (!patientId) return res.status(404).json({ message: "Appointment not found" });

let { category, test_name, result_value, units, reference_range, abnormal, result_date, summary } = req.body;

// normalize
result_value    = emptyToNull(result_value);
units           = emptyToNull(units);
reference_range = emptyToNull(reference_range);
abnormal        = parseBoolOrNull(abnormal);
result_date     = parseDateOrNull(result_date) || parseDateOrNull(apptDate); // ← fallback
summary         = emptyToNull(summary);

// if still missing, reject with 422 (keeps DB happy)
if (!result_date) {
  return res.status(422).json({ message: "result_date is required (YYYY-MM-DD)" });
}

const sql = `
  INSERT INTO diagnostic_results
    (patient_id, doctor_id, appointment_id, category, test_name, result_value, units, reference_range, abnormal, result_date, summary)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
  RETURNING *;
`;
const { rows } = await pool.query(sql, [
  patientId, doctorId, appointmentId, category, test_name,
  result_value, units, reference_range, abnormal, result_date, summary
]);
return res.status(201).json(rows[0]);

  } catch (e) {
    return fail(res, e, "addDiagnostic");
  }
}


// POST /api/doctors/appointments/:id/care-plan
export async function addCarePlan(req, res) {
  try {
    const doctorId = req.doctorId;
    const appointmentId = Number(req.params.id);
    if (!(await assertDoctorOwnsAppointment(doctorId, appointmentId))) return res.status(404).json({ message: "Not found" });

    const ap = await pool.query("SELECT patient_id FROM appointments WHERE id=$1", [appointmentId]);
    const patientId = ap.rows[0]?.patient_id; if (!patientId) return res.status(404).json({ message: "Appointment not found" });

    const { diagnosis_code, diagnosis_text, plan_text, follow_up_date, status } = req.body;
    const sql = `
      INSERT INTO care_plans
        (patient_id, doctor_id, appointment_id, diagnosis_code, diagnosis_text, plan_text, follow_up_date, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING *;
    `;
    const { rows } = await pool.query(sql, [
      patientId, doctorId, appointmentId,
      diagnosis_code ?? null, diagnosis_text, plan_text, follow_up_date ?? null, status ?? 'active'
    ]);
    return res.status(201).json(rows[0]);
  } catch (e) {
    return fail(res, e, "addCarePlan");
  }
}
