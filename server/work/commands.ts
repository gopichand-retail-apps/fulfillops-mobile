import { randomUUID } from "node:crypto"
import type { Receipt, Reconciliation, ReleaseInput, Role, Status } from "../../shared/contracts.ts"
import { type Database, type Tx, transact } from "../db.ts"
import { allow, Failure } from "../failure.ts"
import { digest } from "../identity/credentials.ts"
import { authorize, type Scope, type SiteActor } from "../identity/session.ts"
import { fullDetail, project, type Work, workRow } from "./records.ts"

type Command = { subject: SiteActor; key: string; name: string; correlationId: string; permission: Role[] }
type WorkCommand = Command & { workId: string; expectedVersion: number }
type AuthorizedCommand = Command & { scope: Scope }
export type Outcome = {
  status: Status
  recordId?: string
  claim?: Receipt["claim"]
  details?: Record<string, unknown>
}

const access = (scope: Scope, roles: Role[]) => scope.roles.some((role) => roles.includes(role))

function fingerprint(command: Command, input: unknown, workId?: string) {
  return digest(JSON.stringify([command.name, workId, input]))
}

async function authorizeCommand(tx: Tx, command: Command) {
  const scope = await authorize(tx, command.subject, true)
  allow(access(scope, command.permission), "FORBIDDEN", 403)
  return { ...command, scope }
}

async function lockOperation(tx: Tx, command: AuthorizedCommand) {
  const { scope, key } = command
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `${scope.siteId}:${scope.actor.id}:${key}`,
  ])
  return [scope.siteId, scope.actor.id, key]
}

async function closedOperation(tx: Tx, ids: string[], print: string) {
  const row = (
    await tx.query<{ fingerprint: string; closed_at: Date }>(
      "SELECT fingerprint, closed_at FROM operation_closure WHERE site_id=$1 AND actor=$2 AND operation_id=$3",
      ids,
    )
  ).rows[0]
  if (row) allow(row.fingerprint === print, "IDEMPOTENCY_MISMATCH")
  return row?.closed_at
}

async function recover(tx: Tx, ids: string[], print: string): Promise<Receipt | undefined> {
  const existing = (
    await tx.query<{ fingerprint: string; receipt: Receipt | null }>(
      `SELECT fingerprint,
    CASE WHEN committed_at > clock_timestamp()-interval '7 days' THEN receipt END AS receipt
    FROM operation_receipt WHERE site_id=$1 AND actor=$2 AND operation_id=$3`,
      ids,
    )
  ).rows[0]
  if (existing) {
    allow(existing.fingerprint === print, "IDEMPOTENCY_MISMATCH")
    allow(existing.receipt, "RECEIPT_WINDOW_EXPIRED")
    return existing.receipt
  }
  allow(!(await closedOperation(tx, ids, print)), "OPERATION_CLOSED")
}

async function receiptEvidence(db: Database | Tx, scope: Scope, key: string, includeExpired: boolean) {
  return (
    await db.query<{ command: string; fingerprint: string; receipt: Receipt; history_matched: boolean }>(
      `SELECT r.command,r.fingerprint,r.receipt, EXISTS (
        SELECT 1 FROM work_event e WHERE e.work_id=r.work_id AND e.actor=r.actor AND e.type=r.command
        AND e.revision=(r.receipt->>'revision')::integer
      ) AS history_matched FROM operation_receipt r JOIN work w ON w.id=r.work_id
      WHERE r.site_id=$1 AND r.actor=$2 AND r.operation_id=$3 AND w.site_id=$1 AND w.business_id=$4
      AND ($5 OR r.committed_at>clock_timestamp()-interval '7 days')`,
      [scope.siteId, scope.actor.id, key, scope.businessId, includeExpired],
    )
  ).rows[0]
}

export async function reconcileOperation(
  db: Database,
  command: Command,
  input: unknown,
  workId?: string,
): Promise<Reconciliation> {
  const { key } = command
  const print = fingerprint(command, input, workId)
  return transact(db, async (tx) => {
    const authorized = await authorizeCommand(tx, command)
    const { scope } = authorized
    // Serialize with original delivery. A missing receipt alone cannot prove the command will not commit.
    const ids = await lockOperation(tx, authorized)
    if (workId) await requireWorkAccess(tx, scope, workId)
    const committed = await receiptEvidence(tx, scope, key, true)
    if (committed) {
      if (!workId) await requireWorkAccess(tx, scope, committed.receipt.workId)
      allow(committed.fingerprint === print, "IDEMPOTENCY_MISMATCH")
      allow(committed.history_matched, "OPERATION_HISTORY_UNAVAILABLE", 503)
      return { outcome: "committed", receipt: committed.receipt }
    }
    let closedAt = await closedOperation(tx, ids, print)
    if (!closedAt) {
      closedAt = (
        await tx.query<{ closed_at: Date }>(
          "INSERT INTO operation_closure (site_id,actor,operation_id,fingerprint) VALUES ($1,$2,$3,$4) RETURNING closed_at",
          [...ids, print],
        )
      ).rows[0]?.closed_at
      allow(closedAt, "COMMIT_FAILED", 503)
    }
    return { outcome: "closed_uncommitted", operationId: key, closedAt: closedAt.toISOString() }
  })
}
async function lockedWork(tx: Tx, scope: Scope, workId: string) {
  await workRow(tx, scope, workId, true)
  // A claim may have been inserted while the aggregate lock was waiting.
  return workRow(tx, scope, workId)
}

async function requireWorkAccess(tx: Tx, scope: Scope, workId: string) {
  allow(fullDetail(scope, await lockedWork(tx, scope, workId)), "WORK_UNAVAILABLE", 404)
}

async function save(
  tx: Tx,
  command: AuthorizedCommand,
  ids: { workId: string; revision: number; print: string },
  outcome: Outcome,
) {
  const { scope, key, name, correlationId } = command
  const event = (
    await tx.query<{ at: Date }>(
      `INSERT INTO work_event (id,work_id,actor,type,revision,correlation_id,details)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING at`,
      [
        randomUUID(),
        ids.workId,
        scope.actor.id,
        name,
        ids.revision,
        correlationId,
        JSON.stringify(outcome.details ?? {}),
      ],
    )
  ).rows[0]
  allow(event, "COMMIT_FAILED", 503)
  const receipt: Receipt = {
    operationId: key,
    workId: ids.workId,
    type: name,
    revision: ids.revision,
    status: outcome.status,
    committedAt: event.at.toISOString(),
    claim: outcome.claim,
    recordId: outcome.recordId,
  }
  await tx.query(
    `INSERT INTO operation_receipt (site_id,actor,operation_id,fingerprint,work_id,command,receipt)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [scope.siteId, scope.actor.id, key, ids.print, ids.workId, name, JSON.stringify(receipt)],
  )
  return receipt
}

export async function createRelease(db: Database, base: Command, input: ReleaseInput) {
  allow(Date.parse(input.observedAt) <= Date.now() + 300000, "INVALID_OBSERVATION_TIME", 422)
  return transact(db, async (tx) => {
    const command = await authorizeCommand(tx, base)
    const print = fingerprint(command, input)
    const ids = await lockOperation(tx, command)
    const existing = await recover(tx, ids, print)
    if (existing) {
      await requireWorkAccess(tx, command.scope, existing.workId)
      return existing
    }
    const id = randomUUID()
    const created = await tx.query(
      `INSERT INTO work (id,site_id,business_id,source_release,source_order,source_revision,
      release_authority,observed_at,priority,due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
      [
        id,
        command.scope.siteId,
        command.scope.businessId,
        input.sourceReleaseRef,
        input.sourceOrderRef,
        input.sourceRevision,
        input.releasedByRef,
        input.observedAt,
        input.priority,
        input.dueAt ?? null,
      ],
    )
    allow(created.rowCount, "RELEASE_CONFLICT")
    await tx.query(
      `INSERT INTO work_line (id,work_id,source_ref,sku,bin,aliases,required_units,approved_units)
      SELECT r.id,$1,r.ref,r.sku,r.bin,r.aliases,r.units,r.units
      FROM jsonb_to_recordset($2::jsonb) AS r(id uuid,ref text,sku text,bin text,aliases text[],units integer)`,
      [
        id,
        JSON.stringify(
          input.lines.map((line) => ({
            id: randomUUID(),
            ref: line.sourceLineRef,
            sku: line.sku,
            bin: line.bin,
            aliases: line.barcodeAliases,
            units: line.units,
          })),
        ),
      ],
    )
    return save(
      tx,
      command,
      { workId: id, revision: 1, print },
      { status: "released", details: { lineCount: input.lines.length } },
    )
  })
}

export async function changeWork(
  db: Database,
  command: WorkCommand,
  input: unknown,
  apply: (tx: Tx, work: Work, scope: Scope) => Promise<Outcome>,
) {
  return transact(db, async (tx) => {
    const authorized = await authorizeCommand(tx, command)
    const { scope } = authorized
    const print = fingerprint(command, input, command.workId)
    const ids = await lockOperation(tx, authorized)
    const work = await lockedWork(tx, scope, command.workId)
    const visible = fullDetail(scope, work)
    const existing = await recover(tx, ids, print)
    if (existing) {
      allow(visible, "WORK_UNAVAILABLE", 404)
      return existing
    }
    if (work.revision !== command.expectedVersion) {
      const code = command.name === "work.claim" && work.claim_id ? "ALREADY_CLAIMED" : "VERSION_CONFLICT"
      throw new Failure(409, code, undefined, visible ? { currentWork: project(work) } : undefined)
    }
    if (!visible) {
      if (["claim.release", "line.pick", "line.shortage"].includes(command.name))
        throw new Failure(403, "CLAIM_NOT_OWNED")
      throw new Failure(409, command.name === "work.claim" ? "ALREADY_CLAIMED" : "TRANSITION_DENIED")
    }
    const outcome = await apply(tx, work, scope)
    const revision = work.revision + 1
    await tx.query("UPDATE work SET revision=$2,status=$3,updated_at=clock_timestamp() WHERE id=$1", [
      work.id,
      revision,
      outcome.status,
    ])
    return save(tx, authorized, { workId: work.id, revision, print }, outcome)
  })
}

export async function getReceipt(db: Tx, scope: Scope, key: string, rolesFor: (command: string) => Role[]) {
  const result = await receiptEvidence(db, scope, key, false)
  allow(result && access(scope, rolesFor(result.command)), "RECEIPT_UNAVAILABLE", 404)
  allow(fullDetail(scope, await workRow(db, scope, result.receipt.workId)), "RECEIPT_UNAVAILABLE", 404)
  allow(result.history_matched, "OPERATION_HISTORY_UNAVAILABLE", 503)
  return result.receipt
}
