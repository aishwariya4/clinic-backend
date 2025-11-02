// utils/notifyQueue.js
import pool from "../database.js";
import { addNotification } from "./notify.js";
import { sendEmail } from "./mailer.js";

/** Queue an in-app notification to be sent later (minutes) */
export async function enqueueAppNotification({
  patientId, type, title, body, payload = {}, delayMinutes = 0,
}) {
  await pool.query(
    `INSERT INTO notification_outbox
       (patient_id, channel, type, title, body, payload, send_after)
     VALUES ($1,'app',$2,$3,$4,$5, now() + ($6||' minutes')::interval)`,
    [patientId, type, title, body, payload, delayMinutes]
  );
}

/** Queue an email to be sent later (minutes) */
export async function enqueueEmail({
  patientId, subject, body, delayMinutes = 0,
}) {
  await pool.query(
    `INSERT INTO notification_outbox
       (patient_id, channel, title, body, send_after)
     VALUES ($1,'email',$2,$3, now() + ($4||' minutes')::interval)`,
    [patientId, subject, body, delayMinutes]
  );
}

/** Minimal worker (safe for multi-process via SKIP LOCKED). Call once on startup. */
export function startOutboxWorker({ intervalMs = 60_000 } = {}) {
  setInterval(async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT *
           FROM notification_outbox
          WHERE sent_at IS NULL AND send_after <= now()
          ORDER BY send_after ASC
          LIMIT 50
          FOR UPDATE SKIP LOCKED`
      );

      for (const job of rows) {
        try {
          if (job.channel === "app") {
            await addNotification(
              job.patient_id,
              job.type || "info",
              job.title || "",
              job.body || "",
              job.payload || null
            );
          } else {
            await sendEmail(
              job.patient_id,
              job.title || "Notification",
              job.body || ""
            );
          }
          await client.query(
            `UPDATE notification_outbox
               SET sent_at = now(), error = NULL, attempts = attempts + 1
             WHERE id = $1`,
            [job.id]
          );
        } catch (err) {
          await client.query(
            `UPDATE notification_outbox
               SET error = $2, attempts = attempts + 1
             WHERE id = $1`,
            [job.id, String(err?.message || err)]
          );
        }
      }
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }, intervalMs);
}
