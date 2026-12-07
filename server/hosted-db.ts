import { readFileSync } from "node:fs"
import { isIP } from "node:net"
import pg from "pg"
import type { Database, DatabaseRole } from "./db.ts"

export function openHostedDatabase(env: Record<string, string | undefined>, role: DatabaseRole) {
  const environment = env.ORDERFLOW_ENV
  if (environment !== "rehearsal" && environment !== "staging" && environment !== "production") {
    throw new Error("Select an explicit OrderFlow hosted database profile.")
  }
  const value = role === "app" ? env.ORDERFLOW_DATABASE_URL : env.ORDERFLOW_MIGRATION_URL
  const url = URL.parse(value ?? "")
  const rehearsal = environment === "rehearsal"
  if (
    url?.protocol !== "postgresql:" ||
    url.username !== `orderflow_${role}` ||
    !url.password ||
    url.pathname !== `/orderflow_${environment}` ||
    url.search ||
    url.hash ||
    (rehearsal
      ? url.hostname !== "127.0.0.1" || url.port !== "5764" || !env.ORDERFLOW_DATABASE_CA_FILE
      : isIP(url.hostname) !== 0 ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
        /(?:\blocalhost\b|\bpooler\b|\.(?:local|invalid|test|example)$)/i.test(url.hostname))
  ) {
    throw new Error("Expected the dedicated, direct OrderFlow PostgreSQL connection for this profile.")
  }
  const ca = env.ORDERFLOW_DATABASE_CA_FILE ? readFileSync(env.ORDERFLOW_DATABASE_CA_FILE, "utf8") : undefined
  return new pg.Pool({
    connectionString: value,
    ssl: { rejectUnauthorized: true, ca },
    application_name: `orderflow-${environment}-${role}`,
    max: role === "app" ? 6 : 1,
    connectionTimeoutMillis: 3500,
    idleTimeoutMillis: 10000,
    statement_timeout: 4000,
    lock_timeout: 2500,
    idle_in_transaction_session_timeout: 5000,
  })
}

export async function verifyRuntimeDatabase(db: Database) {
  const metadata = await db.query<{ allowed: boolean }>(`
    SELECT session_user = 'orderflow_app'
      AND current_user = session_user
      AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT has_schema_privilege(current_user,'public','CREATE')
      AND NOT has_any_column_privilege(current_user,'public.membership','UPDATE')
      AND NOT has_table_privilege(current_user,'public.membership','DELETE')
      AND s.ssl AS allowed
    FROM pg_roles r
    JOIN pg_stat_ssl s ON s.pid=pg_backend_pid()
    WHERE r.rolname=current_user
  `)
  if (!metadata.rows[0]?.allowed) throw new Error("OrderFlow runtime role or database TLS is invalid.")
}
