// controllers/waitlistController.js
import pool from "../database.js";
import { acceptOffer, declineOffer, advanceWaitlist } from "../services/waitlistServices.js";

/** POST /patients/waitlist  { doctor_id, date:'YYYY-MM-DD', time:'HH:MM' } */
export async function joinWaitlist(req, res) {
  const patientId = req.user.id;
  const { doctor_id, date, time } = req.body || {};

  if (!Number(doctor_id) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^\d{2}:\d{2}$/.test(String(time))) {
    return res.status(400).json({ message: "doctor_id, date, time required" });
  }

  try {
    // block if patient already has an active appointment with this doctor
    const active = await pool.query(
      `SELECT 1
         FROM appointments
        WHERE patient_id=$1
          AND doctor_id=$2
          AND status IN ('booked','rescheduled')
        LIMIT 1`,
      [patientId, doctor_id]
    );
    if (active.rowCount) {
      return res.status(409).json({
        message: "You already have an active appointment with this doctor. Please reschedule or cancel it instead of joining the waitlist.",
      });
    }

    // prevent duplicate queue on same slot while queued/offered
    const dupe = await pool.query(
      `SELECT 1
         FROM waitlist
        WHERE patient_id=$1 AND doctor_id=$2
          AND day=$3::date AND start_time=$4::time
          AND status IN ('queued','offered')
        LIMIT 1`,
      [patientId, doctor_id, date, time]
    );
    if (dupe.rowCount) return res.status(200).json({ message: "Already queued" });

    // insert
    const { rows: ins } = await pool.query(
      `INSERT INTO waitlist(patient_id, doctor_id, day, start_time)
       VALUES ($1,$2,$3::date,$4::time)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [patientId, doctor_id, date, time]
    );
    if (!ins.length) return res.status(200).json({ message: "Already queued" });

    // ahead count
    const { rows: posRows } = await pool.query(
      `SELECT COUNT(*)::int AS ahead
         FROM waitlist
        WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
          AND status='queued'
          AND queued_at < (SELECT queued_at FROM waitlist WHERE id=$4)`,
      [doctor_id, date, time, ins[0].id]
    );
    const ahead = Number(posRows?.[0]?.ahead ?? 0);
    const position = ahead + 1;

    // names (optional)
    const [{ rows: dr }, { rows: pr }] = await Promise.all([
      pool.query(`SELECT name FROM doctors  WHERE id=$1`, [doctor_id]),
      pool.query(`SELECT name FROM patients WHERE id=$1`, [patientId]),
    ]);

    return res.status(201).json({
      message: "Joined waitlist",
      waitlist_id: ins[0].id,
      ahead,
      position,
      patient_name: pr[0]?.name || null,
      doctor_name: dr[0]?.name || null,
    });
  } catch (e) {
    console.error("joinWaitlist error:", e);
    return res.status(500).json({ message: "Server error" });
  }
}

/** GET /patients/waitlist/my (unchanged) */
export async function myWaitlist(req, res) {
  const patientId = req.user.id;

  // 1) Sweep this patient's expired offers and advance per-slot
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // mark my expired offers
    const { rows: expired } = await client.query(
      `
      UPDATE public.waitlist
         SET status = 'expired'
       WHERE patient_id = $1
         AND status = 'offered'
         AND offer_expires_at <= now()
       RETURNING doctor_id, day, start_time
      `,
      [patientId]
    );

    // advance each unique (doctor_id, day, start_time)
    const seen = new Set();
    for (const r of expired) {
      const key = `${r.doctor_id}|${r.day}|${r.start_time}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await advanceWaitlist(client, r.doctor_id, r.day, r.start_time);
    }

    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("myWaitlist sweep error:", e);
  } finally {
    client.release();
  }

  // 2) Return my waitlist with a computed acceptability flag
  const { rows } = await pool.query(
    `
    SELECT id, doctor_id, patient_id, patient_name, doctor_name,
           day AS date,
           to_char(start_time,'HH24:MI') AS time,
           status, queued_at, offered_at, offer_expires_at,
           (status = 'offered' AND offer_expires_at > now()) AS can_accept
      FROM public.waitlist
     WHERE patient_id = $1
     ORDER BY queued_at DESC
    `,
    [patientId]
  );

  res.json(rows);
}
export async function cancelWaitlist(req, res) {
  const patientId = req.user.id;
  const id = Number(req.params.id);
  const { rowCount } = await pool.query(
    `UPDATE waitlist SET status='cancelled'
      WHERE id=$1 AND patient_id=$2 AND status IN ('queued','offered')`,
    [id, patientId]
  );
  if (!rowCount) return res.status(404).json({ message: "Not found" });
  res.status(204).end();
}

export async function acceptWaitlistOffer(req, res) {
  const patientId = req.user.id;
  const id = Number(req.params.id);
  const r = await acceptOffer(patientId, id);
  if (!r.ok) return res.status(r.code || 400).json({ message: r.msg });
  res.json({ message: "Booked from waitlist" });
}

export async function declineWaitlistOffer(req, res) {
  const patientId = req.user.id;
  const id = Number(req.params.id);
  const r = await declineOffer(patientId, id);
  if (!r.ok) return res.status(r.code || 400).json({ message: r.msg });
  res.json({ message: "Declined" });
}

/** GET /patients/waitlist/my */
