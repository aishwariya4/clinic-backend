// utils/notify.js
import pool from "../database.js";
export async function addNotification(patientId, type, title, body, data=null) {
  await pool.query(
    `INSERT INTO notifications(patient_id, type, title, body, data)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [patientId, type, title, body, data ? JSON.stringify(data) : null]
  );
}
