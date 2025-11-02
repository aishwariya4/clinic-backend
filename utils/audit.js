// utils/audit.js
import crypto from "crypto";
import pool from "../database.js";

/**
 * Suggested table (run in a migration, not here):
 *
 * CREATE TABLE IF NOT EXISTS audit_events (
 *   event_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 *   occurred_at     timestamptz NOT NULL DEFAULT now(),
 *   actor_admin_id  integer,
 *   action          text        NOT NULL,
 *   patient_id      integer,
 *   purpose         text,
 *   metadata        jsonb       DEFAULT '{}'::jsonb,
 *   ip              inet,
 *   user_agent      text,
 *   method          text,
 *   path            text
 * );
 * CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON audit_events (actor_admin_id);
 * CREATE INDEX IF NOT EXISTS idx_audit_events_patient ON audit_events (patient_id);
 * CREATE INDEX IF NOT EXISTS idx_audit_events_time   ON audit_events (occurred_at DESC);
 */

const MAX_META_BYTES = 10 * 1024; // 10KB cap to avoid bloating rows

function toUuid() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
        (c ^ (crypto.randomBytes(1)[0] & (15 >> (c / 4)))).toString(16)
      );
}

function clampMetadata(meta) {
  // Ensure serializable JSON of limited size
  try {
    const json = JSON.stringify(meta ?? {});
    if (Buffer.byteLength(json, "utf8") <= MAX_META_BYTES) {
      return meta ?? {};
    }
    // Too large → include a truncated note
    return { _truncated: true, _approxBytes: Buffer.byteLength(json, "utf8") };
  } catch {
    return { _metaError: "unserializable_metadata" };
  }
}

/**
 * Write an audit event. Never throws (returns { ok: boolean }).
 *
 * @param {Object}  params
 * @param {number}  params.actorAdminId  - Admin user id (required)
 * @param {string}  params.action        - e.g., 'view_patient_list', 'status_change' (required)
 * @param {number?} params.patientId     - Optional patient id if relevant
 * @param {string?} params.purpose       - High-level purpose string
 * @param {object?} params.metadata      - Free-form JSON object (will be size-capped)
 * @param {object?} params.req           - Express request for ip/ua/method/path (optional)
 */
export async function logAudit({
  actorAdminId,
  action,
  patientId = null,
  purpose = null,
  metadata = {},
  req = null,
}) {
  // Basic validation (non-fatal)
  const adminIdNum = Number(actorAdminId);
  if (!Number.isFinite(adminIdNum) || adminIdNum <= 0) {
    console.warn("audit log skipped: invalid actorAdminId:", actorAdminId);
    return { ok: false };
  }
  const act = String(action || "").trim();
  if (!act) {
    console.warn("audit log skipped: empty action");
    return { ok: false };
  }

  // Optional request context
  const ip =
    (req?.headers?.["x-forwarded-for"]?.toString().split(",")[0] || req?.ip || null);
  const userAgent = req?.headers?.["user-agent"] || null;
  const method = req?.method || null;
  const path = req?.originalUrl || req?.url || null;

  const safeMeta = clampMetadata(metadata);
  const eventId = toUuid();

  try {
    await pool.query(
      `INSERT INTO audit_events
         (event_id, actor_admin_id, action, patient_id, purpose, metadata, ip, user_agent, method, path)
       VALUES ($1,       $2,             $3,     $4,        $5,      $6,       $7, $8,        $9,     $10)`,
      [
        eventId,
        adminIdNum,
        act,
        patientId ?? null,
        purpose ?? null,
        safeMeta,
        ip,
        userAgent,
        method,
        path,
      ]
    );
    return { ok: true };
  } catch (e) {
    console.error("audit log failed:", e?.message || e);
    return { ok: false };
  }
}

/**
 * Tiny middleware helper: drop this on any route to log automatically.
 * Example:
 *   router.get("/patients", requireAdminAuth, auditMW("view_patient_list"), handler)
 *
 * You can pass a function to compute metadata/patientId from req.
 */
export function auditMW(action, { purpose = null, patientId = null, metadata = null } = {}) {
  return async (req, _res, next) => {
    try {
      const pid = typeof patientId === "function" ? patientId(req) : patientId;
      const meta = typeof metadata === "function" ? metadata(req) : metadata;
      await logAudit({
        actorAdminId: req.user?.id,
        action,
        patientId: pid ?? null,
        purpose,
        metadata: meta ?? {},
        req,
      });
    } catch (e) {
      // swallow on purpose
      console.warn("auditMW skipped:", e?.message || e);
    } finally {
      next();
    }
  };
}
