// services/waitlistServices.js
import pool from "../database.js";

/** Hold + offer next person for a freed slot */
export async function advanceWaitlist(client, doctorId, day, time) {

   // 0) Expire any old offers for this slot (this is the key fix)
  await client.query(
    `
    UPDATE public.waitlist
       SET status = 'expired'
     WHERE doctor_id = $1
       AND day = $2::date
       AND start_time = $3::time
       AND status = 'offered'
       AND offer_expires_at <= now()
    `,
    [doctorId, day, time]
  );
  // lock slot row
  const { rows: srows } = await client.query(
    `SELECT id, is_booked, hold_patient_id, hold_expires_at
       FROM doctor_time_slots
      WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
      FOR UPDATE`,
    [doctorId, day, time]
  );
  if (!srows.length) return;
  const slot = srows[0];
  if (slot.is_booked) return; // nothing to do

  // if there's an active offer already, ensure the hold matches and stop
  const { rows: offered } = await client.query(
    `SELECT id, patient_id, offer_expires_at
       FROM waitlist
      WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
        AND status='offered' AND offer_expires_at>now()
      ORDER BY queued_at ASC
      LIMIT 1`,
    [doctorId, day, time]
  );
  if (offered.length) {
    const o = offered[0];
    await client.query(
      `UPDATE doctor_time_slots
          SET hold_patient_id=$1, hold_expires_at=$2, is_booked = false
        WHERE id=$3`,
      [o.patient_id, o.offer_expires_at, slot.id]
    );
    return;
  }

  //3) clear expired hold if any
  if (slot.hold_patient_id && slot.hold_expires_at && new Date(slot.hold_expires_at) < new Date()) {
    await client.query(
      `UPDATE doctor_time_slots
          SET hold_patient_id=NULL, hold_expires_at=NULL
        WHERE id=$1`,
      [slot.id]
    );
  }

   // 4) Offer to next queued
  const { rows: next } = await client.query(
    `SELECT id, patient_id
       FROM waitlist
      WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
        AND status='queued'
      ORDER BY queued_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1`,
    [doctorId, day, time]
  );
  if (!next.length)  {
    // 5) Nobody left → free the slot for everyone
    await client.query(
      `
      UPDATE public.doctor_time_slots
         SET is_booked = false,
             hold_patient_id = NULL,
             hold_expires_at = NULL
       WHERE id = $1
      `,
      [slot.id]
    );
    return;
  }

  // offer + set a 20-minute hold
  const { rows: w } = await client.query(
    `UPDATE waitlist
        SET status='offered',
            offered_at=now(),
            offer_expires_at=now() + interval '20 minutes'
      WHERE id=$1
      RETURNING offer_expires_at, patient_id`,
    [next[0].id]
  );
  await client.query(
    `UPDATE doctor_time_slots
        SET hold_patient_id=$1, hold_expires_at=$2
      WHERE id=$3`,
    [w[0].patient_id, w[0].offer_expires_at, slot.id]
  );
}

/** Patient accepts an offer → book slot + create appointment */
export async function acceptOffer(patientId, waitlistId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // lock the waitlist row
    const { rows: wrows } = await client.query(
      `SELECT id, doctor_id, patient_id, day, start_time, offer_expires_at
         FROM waitlist
        WHERE id=$1 AND patient_id=$2 AND status='offered' AND offer_expires_at>now()
        FOR UPDATE`,
      [waitlistId, patientId]
    );
    if (!wrows.length) {
      await client.query("ROLLBACK");
      return { ok: false, code: 409, msg: "Offer not found or expired." };
    }
    const w = wrows[0];

    // lock the slot
    const { rows: srows } = await client.query(
      `SELECT id, is_booked, hold_patient_id, hold_expires_at
         FROM doctor_time_slots
        WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
        FOR UPDATE`,
      [w.doctor_id, w.day, w.start_time]
    );
    if (!srows.length) {
      await client.query("ROLLBACK");
      return { ok: false, code: 404, msg: "Slot not found." };
    }
    const slot = srows[0];

    const holdActive =
      slot.hold_patient_id === patientId &&
      slot.hold_expires_at &&
      new Date(slot.hold_expires_at) > new Date();

    if (slot.is_booked || !holdActive) {
      await client.query("ROLLBACK");
      return { ok: false, code: 409, msg: "Slot no longer available." };
    }

    // book slot
    await client.query(
      `UPDATE doctor_time_slots
          SET is_booked=true, hold_patient_id=NULL, hold_expires_at=NULL
        WHERE id=$1`,
      [slot.id]
    );

    // create appointment
    await client.query(
      `INSERT INTO appointments(patient_id, doctor_id, date, time, status)
       VALUES ($1,$2,$3::date,$4::time,'booked')`,
      [patientId, w.doctor_id, w.day, w.start_time]
    );

    // mark waitlist row
    await client.query(
      `UPDATE waitlist SET status='accepted' WHERE id=$1`,
      [w.id]
    );

    await client.query("COMMIT");
    return { ok: true };
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("acceptOffer", e);
    return { ok: false, code: 500, msg: "Server error" };
  } finally {
    client.release();
  }
}

/** Patient declines → free hold and advance to next */
export async function declineOffer(patientId, waitlistId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: wrows } = await client.query(
      `SELECT id, doctor_id, day, start_time, patient_id, offer_expires_at
   FROM waitlist
  WHERE id=$1 AND patient_id=$2 AND status='offered' AND offer_expires_at > now()
  FOR UPDATE`,
      [waitlistId, patientId]
    );
    if (!wrows.length) {
      await client.query("ROLLBACK");
      return { ok: false, code: 409, msg: "Offer expired" };
    }
    const w = wrows[0];

    // clear hold if it belongs to this patient
    await client.query(
      `UPDATE doctor_time_slots
          SET hold_patient_id=NULL, hold_expires_at=NULL
        WHERE doctor_id=$1 AND day=$2::date AND start_time=$3::time
          AND hold_patient_id=$4`,
      [w.doctor_id, w.day, w.start_time, patientId]
    );

    // mark declined
    await client.query(
      `UPDATE waitlist SET status='declined' WHERE id=$1`,
      [w.id]
    );

    // advance to next in queue
    await advanceWaitlist(client, w.doctor_id, w.day, w.start_time);

    await client.query("COMMIT");
    return { ok: true };
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("declineOffer", e);
    return { ok: false, code: 500, msg: "Server error" };
  } finally {
    client.release();
  }
}
