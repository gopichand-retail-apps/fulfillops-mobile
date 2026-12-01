import { randomUUID } from "node:crypto"
import { z } from "zod"
import { reference, type Summary, status } from "../../shared/contracts.ts"
import type { Tx } from "../db.ts"
import { allow, check } from "../failure.ts"
import type { Scope } from "../identity/session.ts"
import { queryValues } from "./paging.ts"
import { columns, project, type Work, workSource } from "./records.ts"

const filtersSchema = z.strictObject({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  reference: reference.optional(),
  assignment: z.enum(["available", "mine"]).optional(),
  status: status.optional(),
})
type Filter = Omit<z.infer<typeof filtersSchema>, "cursor">
type Snapshot = {
  scope: string
  roles: string
  filter: string
  expires: number
  at: string
  ids: string[]
  truncated: boolean
}

export class WorkQueue {
  private snapshots = new Map<string, Snapshot>()

  async list(db: Tx, scope: Scope, values: URLSearchParams) {
    const { cursor, ...filter } = check(filtersSchema, queryValues(values))
    const now = Date.now()
    for (const [key, snapshot] of this.snapshots) if (snapshot.expires <= now) this.snapshots.delete(key)
    const scopeKey = JSON.stringify([scope.siteId, scope.actor.sessionId])
    const roles = [...scope.roles].sort().join(",")
    const filterKey = JSON.stringify(filter)
    if (cursor) {
      const { id, snapshot, start } = this.continuation(cursor, scopeKey, filterKey, filter.limit)
      allow(snapshot.roles === roles, "GRANT_CHANGED", 403)
      const window = snapshot.ids.slice(start, start + filter.limit)
      const rows = await this.load(db, scope, filter, window)
      const visible = new Map(rows.map((row) => [row.id, project(row)]))
      const items = window.flatMap((workId) => {
        const item = visible.get(workId)
        return item ? [item] : []
      })
      return this.page(id, snapshot, start + filter.limit, items)
    }
    const rows = await this.load(db, scope, filter)
    const id = randomUUID()
    const snapshot = {
      scope: scopeKey,
      roles,
      filter: filterKey,
      expires: now + 60000,
      at: new Date(now).toISOString(),
      ids: rows.slice(0, 1000).map((row) => row.id),
      truncated: rows.length > 1000,
    }
    if (snapshot.ids.length > filter.limit) {
      const scopeRows = [...this.snapshots].filter(([, candidate]) => candidate.scope === scopeKey)
      if (scopeRows.length >= 4 && scopeRows[0]) this.snapshots.delete(scopeRows[0][0])
      if (this.snapshots.size >= 32) {
        const oldest = this.snapshots.keys().next().value
        if (oldest) this.snapshots.delete(oldest)
      }
      this.snapshots.set(id, snapshot)
    }
    return this.page(id, snapshot, filter.limit, rows.slice(0, filter.limit).map(project))
  }

  private continuation(cursor: string, scope: string, filters: string, limit: number) {
    const pieces = cursor.split(".")
    const id = pieces[0] ?? ""
    const start = Number(pieces[1])
    const snapshot = this.snapshots.get(id)
    allow(
      pieces.length === 2 &&
        snapshot &&
        snapshot.scope === scope &&
        snapshot.filter === filters &&
        Number.isInteger(start) &&
        start >= limit &&
        start % limit === 0 &&
        start < snapshot.ids.length,
      "CURSOR_EXPIRED",
    )
    return { id, snapshot, start }
  }

  private page(id: string, snapshot: Snapshot, end: number, items: Summary[]) {
    return {
      items,
      asOf: snapshot.at,
      truncated: snapshot.truncated,
      nextCursor: end < snapshot.ids.length ? `${id}.${end}` : undefined,
    }
  }

  private async load(db: Tx, scope: Scope, filter: Filter, ids?: string[]) {
    const result = await db.query<Work>(
      `SELECT ${columns} ${workSource}
      WHERE w.site_id=$1 AND ($2::text IS NULL OR w.status=$2) AND ($3::text IS NULL OR w.source_order=$3)
      AND ($4::text IS NULL OR ($4='mine' AND c.assignee=$5) OR ($4='available' AND w.status='released'))
      AND ('supervisor'=ANY($6::text[]) OR 'support'=ANY($6::text[])
        OR ('picker'=ANY($6::text[]) AND (w.status='released' OR c.assignee=$5))
        OR ('packer'=ANY($6::text[]) AND w.status IN ('picked','packed','handed_over'))
        OR ('handoff'=ANY($6::text[]) AND w.status IN ('packed','handed_over')))
      AND w.business_id=$7 AND ($8::uuid[] IS NULL OR w.id=ANY($8))
      ORDER BY w.priority DESC,w.due_at ASC NULLS LAST,w.id LIMIT 1001`,
      [
        scope.siteId,
        filter.status ?? null,
        filter.reference ?? null,
        filter.assignment ?? null,
        scope.actor.id,
        scope.roles,
        scope.businessId,
        ids ?? null,
      ],
    )
    return result.rows
  }
}
