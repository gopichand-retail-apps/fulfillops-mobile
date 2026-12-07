import assert from "node:assert/strict"
import { test } from "node:test"
import { z } from "zod"
import * as contract from "../shared/contracts.ts"
import { harness } from "./boundary-fixture.ts"
import { failure, ok, operation } from "./http-fixture.ts"

test("a lost pick reply survives session expiry and restart, then is sealed to the original claim holder", async (t) => {
  const h = await harness(t)
  const supervisor = await h.staff("sup", ["supervisor"])
  const picker = await h.staff("pick", ["picker"])
  const second = await h.staff("pick2", ["picker"])
  const work = await h.release(supervisor.token, 2)
  const path = `/work/${work.workId}`
  const mine = h.at(h.siteA, picker.token)
  const claim = ok(await mine.send(`${path}/claim`, { expectedVersion: 1 }), contract.receipt, 201)
  const line = ok(await mine.read(path), contract.detail).lines?.[0]
  assert(line && claim.claim)
  const key = operation()
  const body = {
    expectedVersion: 2,
    claimId: claim.claim.id,
    productRef: "00042",
    pickedEach: 1,
    source: "manual",
  }
  const pickPath = `${path}/lines/${line.id}/picks`
  const committed = ok(await mine.send(pickPath, body, key), contract.receipt, 201) // reply is then "lost"

  // The idle window closes the session, not the claim.
  await h.owner.query(
    "UPDATE staff_session SET last_seen_at=clock_timestamp()-interval '31 minutes' WHERE digest=$1",
    [(await import("../server/identity/credentials.ts")).digest(picker.token)],
  )
  failure(await mine.send(pickPath, body, key), 401, "UNAUTHENTICATED")
  await h.restart()
  const renewed = h.at(h.siteA, (await h.signIn(picker.loginId)).token)
  assert.deepEqual(ok(await renewed.send(pickPath, body, key), contract.receipt, 201), committed)
  assert.deepEqual(ok(await renewed.read(`/operations/${key}`), contract.receipt), committed)
  failure(await renewed.send(pickPath, { ...body, pickedEach: 2 }, key), 409, "IDEMPOTENCY_MISMATCH")

  const units = await h.owner.query("SELECT picked_units FROM work_line WHERE id=$1", [line.id])
  assert.equal(units.rows[0]?.picked_units, 1)
  const audit = await h.owner.query<{ id: string; revision: number }>(
    "SELECT id,revision FROM work_event WHERE work_id=$1 AND type='line.pick'",
    [work.workId],
  )
  assert.equal(audit.rowCount, 1)
  assert.equal(audit.rows[0]?.revision, committed.revision)
  assert.equal((await h.owner.query("SELECT 1 FROM operation_receipt WHERE operation_id=$1", [key])).rowCount, 1)

  // Closing the claim by reassignment seals the receipt: the new holder cannot read or replay it.
  ok(
    await h.at(h.siteA, supervisor.token).send(`${path}/claim/reassign`, {
      expectedVersion: 3,
      claimId: claim.claim.id,
      assigneeRef: second.personId,
      reason: "Shift change",
    }),
    contract.receipt,
    201,
  )
  const successor = h.at(h.siteA, second.token)
  failure(await successor.read(`/operations/${key}`), 404, "RECEIPT_UNAVAILABLE")
  failure(await successor.send(pickPath, body, key), 409, "VERSION_CONFLICT")
  failure(
    await successor.send(pickPath, { ...body, expectedVersion: 4, claimId: claim.claim.id }, operation()),
    403,
    "CLAIM_NOT_OWNED",
  )
  failure(await renewed.send(pickPath, body, key), 404, "WORK_UNAVAILABLE")
  const after = await h.owner.query("SELECT picked_units FROM work_line WHERE id=$1", [line.id])
  assert.equal(after.rows[0]?.picked_units, 1)
})

test("revoking a grant between return pages and during recovery denies access and keeps durable rows", async (t) => {
  const h = await harness(t)
  const lead = await h.staff("lead", ["supervisor", "picker", "packer", "handoff"])
  const reader = await h.staff("reader", ["handoff"])
  const lane = h.at(h.siteA, lead.token)
  const work = await h.release(lead.token, 5)
  const path = `/work/${work.workId}`
  const claim = ok(await lane.send(`${path}/claim`, { expectedVersion: 1 }), contract.receipt, 201)
  const line = ok(await lane.read(path), contract.detail).lines?.[0]
  assert(line && claim.claim)
  ok(
    await lane.send(`${path}/lines/${line.id}/picks`, {
      expectedVersion: 2,
      claimId: claim.claim.id,
      productRef: "00042",
      pickedEach: 5,
      source: "manual",
    }),
    contract.receipt,
    201,
  )
  const packed = ok(
    await lane.send(`${path}/packages`, {
      expectedVersion: 3,
      reference: "PK",
      contents: [{ lineId: line.id, units: 5 }],
    }),
    contract.receipt,
    201,
  )
  ok(
    await lane.send(`${path}/handoffs`, {
      expectedVersion: 4,
      packageId: packed.recordId,
      pickupRef: "H1",
      method: "pickup",
      observed: true,
      observedAt: new Date().toISOString(),
    }),
    contract.receipt,
    201,
  )
  for (let i = 0; i < 3; i++)
    ok(
      await lane.send(`${path}/returns`, { expectedVersion: 5 + i, lineId: line.id, units: 1, reason: "Intake" }),
      contract.receipt,
      201,
    )
  const own = h.at(h.siteA, reader.token)
  const pages = z.object({ items: z.array(z.object({ id: contract.uuid })), nextCursor: z.string().optional() })
  const firstPage = ok(await own.read(`${path}/returns?limit=1`), pages)
  assert(firstPage.nextCursor)

  // A pending receive is delivered, its reply is lost, and then the grant is revoked.
  const key = operation()
  const target = firstPage.items[0]?.id
  assert(target)
  const receive = { expectedVersion: 8 }
  const receivePath = `${path}/returns/${target}/receive`
  const receipt = ok(await own.send(receivePath, receive, key), contract.receipt, 201)
  const before = await h.owner.query("SELECT count(*)::int AS n FROM return_line WHERE work_id=$1", [work.workId])
  await h.owner.query("UPDATE membership SET revoked_at=clock_timestamp() WHERE site_id=$1 AND person_id=$2", [
    h.siteA,
    reader.personId,
  ])
  const recovery = { tail: receivePath.slice(1), payload: receive }
  for (const attempt of [
    () => own.read(`${path}/returns?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor ?? "")}`),
    () => own.read(path),
    () => own.read(`${path}/history`),
    () => own.read(`/operations/${key}`),
    () => own.read("/work"),
    () => own.send(`/operations/${key}/reconciliation`, recovery),
    () => own.send(receivePath, receive, key),
  ])
    failure(await attempt(), 404, "SCOPE_UNAVAILABLE")

  const after = await h.owner.query("SELECT count(*)::int AS n FROM return_line WHERE work_id=$1", [work.workId])
  assert.deepEqual(after.rows, before.rows)
  assert.equal((await h.owner.query("SELECT 1 FROM operation_closure WHERE operation_id=$1", [key])).rowCount, 0)
  const status = await h.owner.query("SELECT status FROM return_line WHERE id=$1", [target])
  assert.equal(status.rows[0]?.status, "received")
  assert.equal((await h.owner.query("SELECT 1 FROM operation_receipt WHERE operation_id=$1", [key])).rowCount, 1)
  // Receipts belong to the sending actor: another authorized worker at the site cannot read this one.
  failure(await h.at(h.siteA, lead.token).read(`/operations/${receipt.operationId}`), 404, "RECEIPT_UNAVAILABLE")
})

test("a picker with a grant at site B cannot discover work, receipts or history at site A", async (t) => {
  const h = await harness(t)
  const supervisor = await h.staff("sup", ["supervisor"])
  const visitor = await h.staff("visitor", ["picker", "packer", "handoff"], h.siteB)
  const work = await h.release(supervisor.token, 1)
  const path = `/work/${work.workId}`
  const foreign = h.at(h.siteA, visitor.token)
  for (const read of [path, `${path}/returns`, `${path}/history`, "/work", "/report"])
    failure(await foreign.read(read), 404, "SCOPE_UNAVAILABLE")
  failure(await foreign.send(`${path}/claim`, { expectedVersion: 1 }), 404, "SCOPE_UNAVAILABLE")
  // The grant that exists reveals nothing about the other site's identifiers.
  const home = h.at(h.siteB, visitor.token)
  failure(await home.read(path), 404, "WORK_UNAVAILABLE")
  const queue = ok(await home.read("/work"), contract.page)
  assert.deepEqual(queue.items, [])
  assert.equal(
    (await h.owner.query("SELECT count(*)::int AS n FROM work_event WHERE work_id=$1", [work.workId])).rows[0]?.n,
    1,
  )
})
