import assert from "node:assert/strict"
import { test } from "node:test"
import { z } from "zod"
import * as contract from "../shared/contracts.ts"
import { harness } from "./boundary-fixture.ts"
import { failure, ok } from "./http-fixture.ts"

test("a coded shortage reason is validated, audited, shown in history and counted in the report", async (t) => {
  const h = await harness(t)
  const supervisor = await h.staff("sup", ["supervisor"])
  const picker = await h.staff("pick", ["picker"])
  const viewer = await h.staff("view", ["support"])
  const boss = h.at(h.siteA, supervisor.token)
  const mine = h.at(h.siteA, picker.token)
  const work = await h.release(supervisor.token, 10)
  const path = `/work/${work.workId}`
  const claim = ok(await mine.send(`${path}/claim`, { expectedVersion: 1 }), contract.receipt, 201)
  const line = ok(await mine.read(path), contract.detail).lines?.[0]
  assert(line && claim.claim)
  const shortage = (body: object, revision = 2) =>
    mine.send(`${path}/lines/${line.id}/shortages`, {
      expectedVersion: revision,
      claimId: claim.claim?.id,
      ...body,
    })

  // Minimal failing inputs: an unknown code, and the maximum-boundary quantity.
  failure(await shortage({ units: 2, reason: "Bin empty", reasonCode: "lost_in_transit" }), 422, "INVALID_INPUT")
  failure(
    await shortage({ units: 11, reason: "Too many", reasonCode: "damaged" }),
    422,
    "QUANTITY_EXCEEDS_REMAINING",
  )
  assert.equal(
    (await h.owner.query("SELECT 1 FROM work_event WHERE work_id=$1 AND type='line.shortage'", [work.workId]))
      .rowCount,
    0,
  )

  const first = ok(
    await shortage({ units: 2, reason: "Case crushed in bin", reasonCode: "damaged" }),
    contract.receipt,
    201,
  )
  assert.equal(first.status, "exception")
  ok(
    await boss.send(`${path}/shortages/${first.recordId}/resolve`, {
      expectedVersion: 3,
      decision: "wait",
      reason: "Stock check done",
    }),
    contract.receipt,
    201,
  )
  // An installed client that predates reason codes still works and is recorded as "other".
  ok(await shortage({ units: 1, reason: "Legacy client" }, 4), contract.receipt, 201)

  const audit = await h.owner.query<{ code: string; units: number; n: number }>(
    `SELECT details->>'reasonCode' AS code, sum((details->>'units')::int)::int AS units, count(*)::int AS n
     FROM work_event WHERE work_id=$1 AND type='line.shortage' GROUP BY 1 ORDER BY 1`,
    [work.workId],
  )
  assert.deepEqual(audit.rows, [
    { code: "damaged", units: 2, n: 1 },
    { code: "other", units: 1, n: 1 },
  ])

  const history = z
    .object({ items: z.array(z.object({ type: z.string(), reasonCode: z.string().optional() })) })
    .parse(ok(await boss.read(`${path}/history`), z.unknown()))
  assert.deepEqual(
    history.items.filter((item) => item.type === "line.shortage").map((item) => item.reasonCode),
    ["other", "damaged"],
  )
  const redacted = z
    .object({ items: z.array(z.object({ type: z.string(), reasonCode: z.string().optional() })) })
    .parse(ok(await h.at(h.siteA, viewer.token).read(`${path}/history`), z.unknown()))
  assert(redacted.items.every((item) => item.reasonCode === undefined))

  const report = ok(await boss.read("/report"), contract.report)
  assert.equal(report.shortageUnits, 3)
  assert.deepEqual(report.shortageByReason, { damaged: 2, other: 1 })
})
