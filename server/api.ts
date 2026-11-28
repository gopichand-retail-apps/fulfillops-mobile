import { inviteInput, signInInput, uuid } from "../shared/contracts.ts"
import type { Database } from "./db.ts"
import { allow, check } from "./failure.ts"
import { authenticate, authorize, enroll, listSites, signIn, signOut } from "./identity/session.ts"
import { schemaVersion } from "./schema.ts"
import { fulfillment } from "./work/routes.ts"

type ApiRequest = {
  method: string
  uri: string
  authorization?: string
  idempotencyKey?: string | string[]
  correlationId: string
  body: () => Promise<unknown>
}
type ApiResult = { status: number; data?: unknown }
type Admission = { enterIdentity: () => () => void; enterStaff: (actorId: string) => () => void }

export function createDispatcher(db: Database, admission: Admission) {
  const work = fulfillment(db)
  return async (req: ApiRequest): Promise<ApiResult> => {
    const { method, uri, correlationId } = req
    allow(uri.startsWith("/") && !uri.startsWith("//") && uri.length <= 2048, "INVALID_PATH", 400)
    const url = new URL(uri, "http://127.0.0.1")
    if (method === "GET" && url.pathname === "/healthz") return { status: 200, data: { status: "ok" } }
    if (method === "GET" && url.pathname === "/readyz") {
      const version = (
        await db.query<{ version: number }>(`SELECT coalesce(max(version),0) AS version FROM schema_migrations`)
      ).rows[0]?.version
      allow(version === schemaVersion, "SCHEMA_UNAVAILABLE", 503)
      return { status: 200, data: { status: "ok" } }
    }
    if (method === "POST" && ["/v1/sessions", "/v1/invitation-redemptions"].includes(url.pathname)) {
      const release = admission.enterIdentity()
      try {
        const input = await req.body()
        const data =
          url.pathname === "/v1/sessions"
            ? await signIn(db, check(signInInput, input))
            : await enroll(db, check(inviteInput, input))
        return { status: 201, data }
      } finally {
        release()
      }
    }
    const actor = await authenticate(db, req.authorization)
    const release = admission.enterStaff(actor.id)
    try {
      if (method === "DELETE" && url.pathname === "/v1/sessions/current") {
        await signOut(db, actor)
        return { status: 204 }
      }
      if (method === "GET" && url.pathname === "/v1/sites")
        return { status: 200, data: await listSites(db, actor) }
      const route = /^\/v1\/sites\/([^/]+)\/(.+)$/.exec(url.pathname)
      allow(route?.[2], "ROUTE_UNAVAILABLE", 404)
      const scope = await authorize(db, actor, check(uuid, route[1]))
      return await work({
        scope,
        method,
        tail: route[2],
        query: url.searchParams,
        correlationId,
        body: () => req.body(),
        operation: () => check(uuid, req.idempotencyKey),
      })
    } finally {
      release()
    }
  }
}
