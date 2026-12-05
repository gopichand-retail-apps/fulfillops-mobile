import { z } from "zod"
import { type ReturnStatus, returnStatus, shortageReason, uuid, version } from "../../shared/contracts.ts"
import type { Tx } from "../db.ts"
import { allow, check } from "../failure.ts"

const limit = z.coerce.number().int().min(1).max(100).default(20)
const historyQuery = z.strictObject({
  limit,
  cursor: z
    .string()
    .regex(/^[1-9]\d{0,9}$/)
    .transform(Number)
    .pipe(version)
    .optional(),
})
const returnQuery = z.strictObject({ limit, cursor: uuid.optional(), status: returnStatus.optional() })
type ReturnQuery = z.infer<typeof returnQuery>
type HistoryQuery = z.infer<typeof historyQuery>

export function queryValues(values: URLSearchParams) {
  const entries = Object.fromEntries(values)
  allow([...values].length === Object.keys(entries).length, "INVALID_QUERY", 400)
  return entries
}

export async function historyRows(db: Tx, workId: string, full: boolean, query: HistoryQuery) {
  const rows = (
    await db.query<{
      id: string
      type: string
      at: Date
      revision: number
      actor: string
      reason_code: string | null
    }>(
      `SELECT id,type,at,revision,actor,details->>'reasonCode' AS reason_code FROM work_event
        WHERE work_id=$1 AND ($2::int IS NULL OR revision<$2) ORDER BY revision DESC LIMIT $3`,
      [workId, query.cursor ?? null, query.limit],
    )
  ).rows
  return rows.map((event) => ({
    eventId: event.id,
    type: event.type,
    at: event.at.toISOString(),
    revision: event.revision,
    actorRef: full ? event.actor : undefined,
    reasonCode: full && event.reason_code ? shortageReason.parse(event.reason_code) : undefined,
  }))
}

export async function returnRows(db: Tx, workId: string, query: ReturnQuery) {
  return (
    await db.query<{
      id: string
      lineId: string
      units: number
      status: ReturnStatus
      condition: string | null
      disposition: string | null
    }>(
      `SELECT id,line_id AS "lineId",requested_units AS units,status,condition,disposition FROM return_line
        WHERE work_id=$1 AND ($2::uuid IS NULL OR id>$2) AND ($3::text IS NULL OR status=$3) ORDER BY id LIMIT $4`,
      [workId, query.cursor ?? null, query.status ?? null, query.limit],
    )
  ).rows
}

export async function historyPage(db: Tx, workId: string, full: boolean, values: URLSearchParams) {
  const query = check(historyQuery, queryValues(values))
  const rows = await historyRows(db, workId, full, { ...query, limit: query.limit + 1 })
  const items = rows.slice(0, query.limit)
  return { items, nextCursor: rows.length > query.limit ? String(items.at(-1)?.revision) : undefined }
}

export async function returnPage(db: Tx, workId: string, values: URLSearchParams) {
  const query = check(returnQuery, queryValues(values))
  const rows = await returnRows(db, workId, { ...query, limit: query.limit + 1 })
  const items = rows.slice(0, query.limit)
  return { items, nextCursor: rows.length > query.limit ? items.at(-1)?.id : undefined }
}
