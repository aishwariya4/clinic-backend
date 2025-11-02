// database.js
import dotenv from "dotenv";
import pkg from "pg";
import pg from "pg";

pg.types.setTypeParser(1082, v => v);    // DATE -> 'YYYY-MM-DD'
pg.types.setTypeParser(1114, v => v);    // TIMESTAMP WITHOUT TZ as string
pg.types.setTypeParser(1184, v => v);    // TIMESTAMPTZ as string


dotenv.config();

const { Pool } = pkg;

// Prefer a single URL if provided (common in Render/Railway/Fly/Heroku)
const useUrl = Boolean(process.env.DATABASE_URL);

const common = {
  idleTimeoutMillis: 30000,      // close idle clients after 30s
  connectionTimeoutMillis: 5000, // fail if not connected in 5s
};

const pool = useUrl
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      // Enable SSL in cloud if needed: set DB_SSL=true
      ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : undefined,
      ...common,
    })
  : new Pool({
      user: process.env.DB_USER,
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      password: process.env.DB_PASSWORD || undefined,
      port: parseInt(process.env.DB_PORT || "5432", 10),
      ...common,
    });

// Optional: basic pool diagnostics
pool.on("error", (err) => {
  console.error("❌ Postgres pool error:", err.message || err);
});

// Health check (no client leak)
(async () => {
  try {
    await pool.query("SELECT 1");
    if (process.env.NODE_ENV !== "production") {
      console.log("✅ Connected to PostgreSQL database");
    }
  } catch (err) {
    console.error("❌ PostgreSQL connection error:", err.message || err);
    process.exit(1);
  }
})();

export default pool;