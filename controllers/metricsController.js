import pool from "../database.js";

/**
 * GET /api/admins/metrics/appointments-by-dept
 * Query:
 *   granularity = day|week|month   (default: day)
 *   days        = integer          (defaults: 7 for day, 12 for week/month)
 *   from, to    = YYYY-MM-DD       (optional explicit range; overrides days)
 *
 * Aggregates by doctors.specialization using (date + time).
 * Returns both booked and completed counts for each time bucket.
 */
export async function getAppointmentsByDepartment(req, res) {
  try {
    const g = String(req.query.granularity || "day").toLowerCase();
    const granularity = ["day", "week", "month"].includes(g) ? g : "day";

    // default window (7 days or 12 weeks/months)
    const defaultDays = granularity === "day" ? 7 : 12;
    const days = Math.min(
      Math.max(parseInt(req.query.days || defaultDays, 10) || defaultDays, 1),
      365
    );

    // our schema has separate date + time; combine to timestamp
    const startsAtExpr = "(a.date::timestamp + a.time)";

    const bucketExpr =
      granularity === "day"
        ? `date_trunc('day', ${startsAtExpr})::date`
        : granularity === "week"
        ? `date_trunc('week', ${startsAtExpr})::date`
        : `date_trunc('month', ${startsAtExpr})::date`;

    const haveRange = req.query.from && req.query.to;
    const values = [];

    const rangeCTE = haveRange
      ? `
        SELECT
          (date_trunc('${granularity}', $1::date))::date AS start_bucket,
          (date_trunc('${granularity}', $2::date))::date AS end_bucket
      `
      : `
        SELECT
          (date_trunc('${granularity}', now()) - (${days - 1}) * interval '1 ${granularity}')::date AS start_bucket,
          (date_trunc('${granularity}', now()))::date AS end_bucket
      `;

    if (haveRange) {
      values.push(req.query.from, req.query.to);
    }

    const sql = `
      WITH bounds AS (${rangeCTE}),
      buckets AS (
        SELECT generate_series(
          (SELECT start_bucket FROM bounds),
          (SELECT end_bucket   FROM bounds),
          ('1 ${granularity}')::interval
        )::date AS bucket
      ),
      depts AS (
        SELECT DISTINCT COALESCE(d.specialization, 'Unknown') AS dept
        FROM public.doctors d
      ),
      agg AS (
        SELECT
          ${bucketExpr} AS bucket,
          COALESCE(d.specialization, 'Unknown') AS dept,
          COUNT(*) FILTER (WHERE a.status = 'booked')::int    AS booked,
          COUNT(*) FILTER (WHERE a.status = 'completed')::int AS completed
        FROM public.appointments a
        JOIN public.doctors d ON d.id = a.doctor_id
        WHERE ${startsAtExpr} >= (SELECT start_bucket FROM bounds)
          AND ${startsAtExpr}  < ((SELECT end_bucket FROM bounds) + interval '1 ${granularity}')
        GROUP BY 1, 2
      )
      SELECT b.bucket, dd.dept,
             COALESCE(agg.booked, 0)    AS booked,
             COALESCE(agg.completed, 0) AS completed
      FROM buckets b
      CROSS JOIN depts dd
      LEFT JOIN agg ON agg.bucket = b.bucket AND agg.dept = dd.dept
      ORDER BY b.bucket ASC, dd.dept ASC;
    `;

    const { rows } = await pool.query(sql, values);

    // shape for the chart
    const map = new Map();
    const allDepts = new Set();
    for (const r of rows) {
      const key = String(r.bucket);
      if (!map.has(key)) map.set(key, { period: key });
      allDepts.add(r.dept);
      map.get(key)[`${r.dept}_booked`] = r.booked;
      map.get(key)[`${r.dept}_completed`] = r.completed;
    }

    const series = Array.from(map.values());
    const departments = Array.from(allDepts);

    res.json({ granularity, series, departments });
  } catch (err) {
    console.error("metrics/appointments-by-dept error:", err);
    res.status(500).json({ message: "Metrics query failed" });
  }
}
