import { randomUUID } from "node:crypto"
import type { TestContext } from "node:test"
import { z } from "zod"
import { openDatabase } from "../server/db.ts"
import { invite } from "../server/identity/operator.ts"
import * as contract from "../shared/contracts.ts"
import { call, close, listen, ok, operation, pwd } from "./http-fixture.ts"

// Each test builds its own business, so it never reads another suite's rows.
export async function harness(t: TestContext) {
  const owner = openDatabase(process.env.ORDERFLOW_MIGRATION_URL, "owner", "test")
  const db = openDatabase(process.env.ORDERFLOW_DATABASE_URL, "app", "test")
  let service = await listen(db)
  t.after(async () => {
    await close(service.api)
    await db.end()
    await owner.end()
  })
  const business = randomUUID()
  const siteA = randomUUID()
  const siteB = randomUUID()
  const ref = `RB-${business.slice(0, 8)}`
  await owner.query("INSERT INTO business (id,name) VALUES ($1,$2)", [business, ref])
  await owner.query(
    "INSERT INTO site (id,business_id,name,time_zone) VALUES ($1,$3,'A','America/Chicago'),($2,$3,'B','America/Chicago')",
    [siteA, siteB, business],
  )
  const invoke = (input: Parameters<typeof call>[1]) => call(service.base, input)
  async function signIn(loginId: string) {
    return ok(await invoke({ path: "/v1/sessions", payload: { loginId, password: pwd } }), contract.session, 201)
  }
  async function staff(name: string, roles: contract.Role[], site = siteA) {
    const loginId = `${name}-${business}`
    const invitation = await invite(owner, { siteId: site, loginId, roles })
    const enrolled = ok(
      await invoke({ path: "/v1/invitation-redemptions", payload: { invitation, password: pwd } }),
      z.object({ personId: contract.uuid }),
      201,
    )
    return { ...enrolled, ...(await signIn(loginId)), loginId }
  }
  const at = (site: string, token: string) => ({
    read: (path: string) => invoke({ token, path: `/v1/sites/${site}${path}` }),
    send: (path: string, payload: unknown, key = operation()) =>
      invoke({ token, path: `/v1/sites/${site}${path}`, payload, key }),
  })
  async function release(token: string, units = 2, site = siteA) {
    return ok(
      await at(site, token).send("/releases", {
        sourceReleaseRef: `${ref}-${randomUUID().slice(0, 8)}`,
        sourceOrderRef: `${ref}-${randomUUID().slice(0, 8)}`,
        sourceRevision: 1,
        releasedByRef: "Boundary manifest",
        observedAt: new Date().toISOString(),
        priority: 3,
        lines: [{ sourceLineRef: "1", sku: "00042", bin: "A-01", unit: "EA", units }],
      }),
      contract.receipt,
      201,
    )
  }
  return {
    owner,
    siteA,
    siteB,
    invoke,
    signIn,
    staff,
    at,
    release,
    restart: async () => {
      await close(service.api)
      service = await listen(db)
    },
  }
}
