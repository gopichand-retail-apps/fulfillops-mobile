import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { z } from "zod"
import { openDatabase } from "../server/db.ts"
import { openHostedDatabase, verifyRuntimeDatabase } from "../server/hosted-db.ts"
import { invite } from "../server/identity/operator.ts"
import * as contract from "../shared/contracts.ts"
import { call, close, failure, listen, ok, operation, pwd } from "./http-fixture.ts"

test("paged returns preserve every accepted return and work revision", async (t) => {
  const env = process.env
  const rehearsal = env.ORDERFLOW_ENV === "rehearsal"
  const owner = rehearsal
    ? openHostedDatabase(env, "owner")
    : openDatabase(env.ORDERFLOW_MIGRATION_URL, "owner", "test")
  const db = rehearsal ? openHostedDatabase(env, "app") : openDatabase(env.ORDERFLOW_DATABASE_URL, "app", "test")
  const local = rehearsal ? undefined : await listen(db)
  const base = local?.base ?? "https://127.0.0.1:5771"
  t.after(async () => {
    if (local) await close(local.api)
    await db.end()
    await owner.end()
  })
  if (rehearsal) {
    await verifyRuntimeDatabase(db)
    await assert.rejects(verifyRuntimeDatabase(owner), /runtime role/)
    assert.equal((await call(base, { path: "/readyz" })).status, 200)
  }
  const business = randomUUID()
  const site = randomUUID()
  const ref = `V6-${business.slice(0, 8)}`
  const sitePath = `/v1/sites/${site}`
  await owner.query("INSERT INTO business (id,name) VALUES ($1,$2)", [business, ref])
  await owner.query("INSERT INTO site (id,business_id,name,time_zone) VALUES ($1,$2,$3,'America/Chicago')", [
    site,
    business,
    ref,
  ])
  async function token(name: string, roles: contract.Role[]) {
    const loginId = `${name}-${business}`
    const invitation = await invite(owner, { siteId: site, loginId, roles })
    assert.equal(
      (await call(base, { path: "/v1/invitation-redemptions", payload: { invitation, password: pwd } })).status,
      201,
    )
    return ok(
      await call(base, { path: "/v1/sessions", payload: { loginId, password: pwd } }),
      contract.session,
      201,
    ).token
  }
  const worker = await token("returns", ["supervisor", "picker", "packer", "handoff"])
  const viewer = await token("redacted", ["support"])
  const read = (path: string, actor = worker) => call(base, { token: actor, path: sitePath + path })
  const post = async (path: string, payload: object, key = operation()) =>
    ok(await call(base, { token: worker, path: sitePath + path, key, payload }), contract.receipt, 201)
  const released = await post("/releases", {
    sourceReleaseRef: ref,
    sourceOrderRef: ref,
    sourceRevision: 1,
    releasedByRef: "IT manifest",
    observedAt: new Date().toISOString(),
    priority: 3,
    lines: [{ sourceLineRef: "1", sku: "ONE-SKU", bin: "A1", unit: "EA", units: 102 }],
  })
  const job = `/work/${released.workId}`
  const claim = await post(`${job}/claim`, { expectedVersion: 1 })
  const line = ok(await read(job), contract.detail).lines?.[0]
  assert(line)
  await post(`${job}/lines/${line.id}/picks`, {
    expectedVersion: 2,
    claimId: claim.claim?.id,
    productRef: line.sku,
    pickedEach: 102,
    source: "manual",
  })
  const packed = await post(`${job}/packages`, {
    expectedVersion: 3,
    reference: "V6-PACK",
    contents: [{ lineId: line.id, units: 102 }],
  })
  await post(`${job}/handoffs`, {
    expectedVersion: 4,
    packageId: packed.recordId,
    pickupRef: "V6-HANDOFF",
    method: "pickup",
    observed: true,
    observedAt: new Date().toISOString(),
  })
  const returns = `${job}/returns`
  const accepted: string[] = []
  for (let i = 0; i < 101; i++) {
    const result = await post(returns, {
      expectedVersion: 5 + i,
      lineId: line.id,
      units: 1,
      reason: "Synthetic intake",
    })
    assert(result.recordId)
    accepted.push(result.recordId)
  }
  const detail = ok(await read(job), contract.detail)
  assert.equal(detail.work.revision, 106)
  assert.equal(detail.returns?.length, 100)
  assert.equal(detail.history.length, 50)
  assert.deepEqual(detail.allowedActions, ["open_return", "disposition", "receive", "inspect"])
  const returnPages = z.object({
    items: z.array(z.object({ id: contract.uuid })),
    nextCursor: z.string().optional(),
  })
  const historyPages = z.object({
    items: z.array(z.object({ revision: contract.version, actorRef: contract.uuid.optional() })),
    nextCursor: z.string().optional(),
  })
  const first = ok(await read(`${returns}?status=requested&limit=20`), returnPages)
  assert(first.nextCursor)
  const received: string[] = first.items.map(({ id }) => id)
  let cursor: string | undefined = first.nextCursor
  while (cursor) {
    const path: string = `${returns}?status=requested&limit=20&cursor=${encodeURIComponent(cursor)}`
    const reply: z.infer<typeof returnPages> = ok(await read(path), returnPages)
    assert.deepEqual(ok(await read(path), returnPages), reply)
    received.push(...reply.items.map(({ id }) => id))
    cursor = reply.nextCursor
  }
  assert.deepEqual(received, [...accepted].sort())
  const target = received.at(-1)
  assert(target && !detail.returns?.some(({ id }) => id === target))
  const history = `${job}/history?limit=20`
  const pageOne = ok(await read(history), historyPages)
  assert(pageOne.nextCursor)
  const receiveKey = operation()
  const next = `${returns}/${target}/receive`
  const receipt = await post(next, { expectedVersion: 106 }, receiveKey)
  assert.equal(receipt.recordId, target)
  assert.deepEqual(await post(next, { expectedVersion: 106 }, receiveKey), receipt)
  const revisions = pageOne.items.map(({ revision }) => revision)
  cursor = pageOne.nextCursor
  while (cursor) {
    const reply: z.infer<typeof historyPages> = ok(
      await read(`${history}&cursor=${encodeURIComponent(cursor)}`),
      historyPages,
    )
    revisions.push(...reply.items.map(({ revision }) => revision))
    cursor = reply.nextCursor
  }
  assert.deepEqual(
    revisions,
    Array.from({ length: 106 }, (_, i) => 106 - i),
  )
  assert.equal(ok(await read(history), historyPages).items[0]?.revision, 107)
  assert.equal(ok(await read(`${returns}?status=received`), returnPages).items[0]?.id, target)
  const newlyAccepted = await post(returns, {
    expectedVersion: 107,
    lineId: line.id,
    units: 1,
    reason: "Arrived between pages",
  })
  assert(newlyAccepted.recordId)
  const liveContinuation = ok(
    await read(`${returns}?status=requested&limit=100&cursor=${encodeURIComponent(first.nextCursor)}`),
    returnPages,
  )
  const expected = received.slice(20, -1)
  if (newlyAccepted.recordId > first.nextCursor) expected.push(newlyAccepted.recordId)
  assert.deepEqual(
    liveContinuation.items.map(({ id }) => id),
    expected.sort(),
  )
  failure(await read(returns, viewer), 404, "WORK_UNAVAILABLE")
  assert(ok(await read(history, viewer), historyPages).items.every((event) => event.actorRef === undefined))
  const stored = await owner.query(
    `SELECT status, requested_units AS units,
       (SELECT count(*)::int FROM operation_receipt WHERE operation_id=$2) AS receipts
       FROM return_line WHERE id=$1`,
    [target, receiveKey],
  )
  assert.deepEqual(stored.rows, [{ status: "received", units: 1, receipts: 1 }])
})
