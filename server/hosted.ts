import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { releaseOrigin } from "../tools/release-profile.mjs"
import { openHostedDatabase, verifyRuntimeDatabase } from "./hosted-db.ts"
import { createApi } from "./http.ts"
import { schemaVersion } from "./schema.ts"

async function serve(env: NodeJS.ProcessEnv) {
  const rehearsal = env.ORDERFLOW_ENV === "rehearsal"
  const origin = releaseOrigin(env.ORDERFLOW_HTTPS_ORIGIN, rehearsal)
  const port = Number(env.ORDERFLOW_HTTPS_PORT ?? (origin.port || "443"))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (rehearsal && port !== Number(origin.port))) {
    throw new Error("Invalid OrderFlow HTTPS listen port.")
  }
  if (!env.ORDERFLOW_HTTPS_CERT_FILE || !env.ORDERFLOW_HTTPS_KEY_FILE || env.ORDERFLOW_MIGRATION_URL) {
    throw new Error("Configure runtime-only OrderFlow TLS and database credentials.")
  }
  const [cert, key] = await Promise.all([
    readFile(env.ORDERFLOW_HTTPS_CERT_FILE),
    readFile(env.ORDERFLOW_HTTPS_KEY_FILE),
  ])
  const database = openHostedDatabase(env, "app")
  database.on("error", () => console.error("OrderFlow idle database connection failed."))
  try {
    await verifyRuntimeDatabase(database)
    const schema = await database.query<{ version: number }>(
      "SELECT max(version) AS version FROM schema_migrations",
    )
    if (schema.rows[0]?.version !== schemaVersion) throw new Error("Run the reviewed OrderFlow migrations first.")
    const api = createApi(database, { port, log: true, https: { host: origin.host, tls: { cert, key } } })
    api.listen(port, rehearsal ? "127.0.0.1" : "0.0.0.0")
    await once(api, "listening")
    console.log(`OrderFlow HTTPS ready at schema ${schemaVersion}.`)
    const stop = () => api.close(() => void database.end())
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  } catch (error) {
    await database.end()
    throw error
  }
}

try {
  await serve(process.env)
} catch {
  console.error("OrderFlow HTTPS startup failed. Check profile, certificate, runtime role, schema and port.")
  process.exitCode = 1
}
