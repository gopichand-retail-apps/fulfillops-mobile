import type { z } from "zod"
import type { Role } from "../../shared/contracts.ts"
import * as schemas from "../../shared/contracts.ts"
import { type Database, type Tx, transact } from "../db.ts"
import { check, Failure } from "../failure.ts"
import { authorize, type Scope, type SiteActor } from "../identity/session.ts"
import { changeWork, createRelease, getReceipt, type Outcome, reconcileOperation } from "./commands.ts"
import { WorkQueue } from "./queue.ts"
import { readDetail, readWorkPage, type Work } from "./records.ts"
import { readReport } from "./reports.ts"
import { openReturn, progressReturn } from "./returns.ts"
import * as transition from "./transitions.ts"

type Context = { tx: Tx; work: Work; scope: Scope }
type CommandRoute = {
  name: string
  roles: Role[]
  path: RegExp
  transition: (context: Context, path: string | undefined, body: unknown) => Promise<Outcome>
  parse: (body: unknown) => { expectedVersion: number }
}
function command<T extends { expectedVersion: number }>(
  config: { name: string; roles: Role[]; path: RegExp; schema: z.ZodType<T> },
  invoke: (context: Context, path: string, body: T) => Promise<Outcome>,
): CommandRoute {
  return {
    ...config,
    parse: (body) => check(config.schema, body),
    transition: (context, id, body) => invoke(context, id ?? "", check(config.schema, body)),
  }
}
const routes: CommandRoute[] = [
  command({ name: "work.claim", roles: ["picker"], path: /^claim$/, schema: schemas.expected }, transition.claim),
  command(
    { name: "claim.release", roles: ["picker"], path: /^claim\/release$/, schema: schemas.releaseClaim },
    (c, _, b) => transition.releaseClaim(c, b),
  ),
  command(
    { name: "claim.reassign", roles: ["supervisor"], path: /^claim\/reassign$/, schema: schemas.reassign },
    (c, _, b) => transition.reassign(c, b),
  ),
  command(
    { name: "line.pick", roles: ["picker"], path: /^lines\/([^/]+)\/picks$/, schema: schemas.pick },
    transition.pick,
  ),
  command(
    { name: "line.shortage", roles: ["picker"], path: /^lines\/([^/]+)\/shortages$/, schema: schemas.shortage },
    transition.reportShortage,
  ),
  command(
    {
      name: "shortage.resolve",
      roles: ["supervisor"],
      path: /^shortages\/([^/]+)\/resolve$/,
      schema: schemas.resolution,
    },
    transition.resolve,
  ),
  command({ name: "work.pack", roles: ["packer"], path: /^packages$/, schema: schemas.packing }, (c, _, b) =>
    transition.pack(c, b),
  ),
  command({ name: "work.handoff", roles: ["handoff"], path: /^handoffs$/, schema: schemas.handoff }, (c, _, b) =>
    transition.handoff(c, b),
  ),
  command({ name: "work.cancel", roles: ["supervisor"], path: /^cancel$/, schema: schemas.cancel }, (c, _, b) =>
    transition.cancel(c, b),
  ),
  command(
    { name: "return.open", roles: ["handoff", "supervisor"], path: /^returns$/, schema: schemas.requestReturn },
    (c, _, b) => openReturn(c, b),
  ),
  command(
    { name: "return.receive", roles: ["handoff"], path: /^returns\/([^/]+)\/receive$/, schema: schemas.expected },
    (c, id) => progressReturn(c, id, { step: "receive" }),
  ),
  command(
    {
      name: "return.inspect",
      roles: ["handoff"],
      path: /^returns\/([^/]+)\/inspections$/,
      schema: schemas.inspect,
    },
    (c, id, body) => progressReturn(c, id, { step: "inspect", body }),
  ),
  command(
    {
      name: "return.disposition",
      roles: ["supervisor"],
      path: /^returns\/([^/]+)\/disposition$/,
      schema: schemas.disposition,
    },
    (c, id, body) => progressReturn(c, id, { step: "disposition", body }),
  ),
]
const rolesFor = (name: string): Role[] =>
  name === "release.create" ? ["supervisor"] : (routes.find((route) => route.name === name)?.roles ?? [])

const workPath = /^work\/([^/]+)(?:\/(.+))?$/
const releaseCommand = { name: "release.create", permission: rolesFor("release.create") }

function workCommand(path: string) {
  const match = workPath.exec(path)
  if (!match?.[2]) return
  const tail = match[2]
  const route = routes.find((item) => item.path.test(tail))
  if (!route) return
  const id = route.path.exec(tail)?.[1]
  return {
    route,
    workId: check(schemas.uuid, match[1]),
    resource: id ? check(schemas.uuid, id) : undefined,
  }
}

export function fulfillment(db: Database) {
  const queue = new WorkQueue()
  return async (exchange: {
    method: string
    tail: string
    subject: SiteActor
    query: URLSearchParams
    body: () => Promise<unknown>
    operation: () => string
    correlationId: string
  }) => {
    const { method, tail, subject, query } = exchange
    const work = workPath.exec(tail)
    if (method === "GET") {
      const data = await transact(
        db,
        async (tx) => {
          const scope = await authorize(tx, subject)
          if (tail === "work") return queue.list(tx, scope, query)
          if (tail === "report") return readReport(tx, scope)
          if (work && !work[2]) return readDetail(tx, scope, check(schemas.uuid, work[1]))
          if (work && (work[2] === "returns" || work[2] === "history"))
            return readWorkPage(tx, scope, check(schemas.uuid, work[1]), work[2], query)
          const operation = /^operations\/([^/]+)$/.exec(tail)
          if (operation) return getReceipt(tx, scope, check(schemas.uuid, operation[1]), rolesFor)
          throw new Failure(404, "ROUTE_UNAVAILABLE")
        },
        true,
      )
      return { status: 200, data }
    }
    const reconciliation = /^operations\/([^/]+)\/reconciliation$/.exec(tail)
    if (method === "POST" && reconciliation) {
      const { tail: original, payload } = check(schemas.reconciliationInput, await exchange.body())
      const base = { subject, key: check(schemas.uuid, reconciliation[1]), correlationId: exchange.correlationId }
      if (original === "releases") {
        const input = check(schemas.releaseInput, payload)
        return { status: 200, data: await reconcileOperation(db, { ...base, ...releaseCommand }, input) }
      }
      const target = workCommand(original)
      if (!target) throw new Failure(422, "INVALID_INPUT")
      const { route, workId, resource } = target
      const data = await reconcileOperation(
        db,
        { ...base, name: route.name, permission: route.roles },
        { resource, body: route.parse(payload) },
        workId,
      )
      return { status: 200, data }
    }
    if (method === "POST" && tail === "releases") {
      const body = check(schemas.releaseInput, await exchange.body())
      const data = await createRelease(
        db,
        {
          subject,
          key: exchange.operation(),
          correlationId: exchange.correlationId,
          ...releaseCommand,
        },
        body,
      )
      return { status: 201, data }
    }
    if (method === "POST" && work?.[2]) {
      const target = workCommand(tail)
      if (target) {
        const { route, workId, resource } = target
        const body = route.parse(await exchange.body())
        const command = {
          subject,
          key: exchange.operation(),
          correlationId: exchange.correlationId,
          name: route.name,
          permission: route.roles,
          workId,
          expectedVersion: body.expectedVersion,
        }
        const data = await changeWork(db, command, { resource, body }, (tx, w, scope) =>
          route.transition({ tx, work: w, scope }, resource, body),
        )
        return { status: 201, data }
      }
    }
    throw new Failure(404, "ROUTE_UNAVAILABLE")
  }
}
