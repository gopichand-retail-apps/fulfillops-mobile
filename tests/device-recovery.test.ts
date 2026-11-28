import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { test } from "node:test"
import type { Receipt } from "../shared/contracts.ts"

test("device retains a pending key across restart and isolates recovery by account and site", async (t) => {
  const directory = mkdtempSync(".local/orderflow-device-test-")
  const path = join(directory, "device.db")
  function open() {
    const db = new DatabaseSync(path)
    const runAsync = async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args)
    const connection = {
      execAsync: async (sql: string) => db.exec(sql),
      getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) ?? null,
      getAllAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args),
      runAsync,
      closeAsync: async () => db.close(),
      withExclusiveTransactionAsync: async (run: (tx: { runAsync: typeof runAsync }) => Promise<void>) => {
        db.exec("BEGIN IMMEDIATE")
        try {
          await run(connection)
          db.exec("COMMIT")
        } catch (error) {
          db.exec("ROLLBACK")
          throw error
        }
      },
    }
    return connection
  }
  Object.defineProperty(globalThis, "__DEV__", { value: true, configurable: true })
  Object.defineProperty(globalThis, "openOrderFlowTestSqlite", { value: open, configurable: true })
  const modules: Record<string, string> = {
    "expo-crypto": 'export { randomUUID } from "node:crypto"',
    "expo-secure-store": "export {}",
    "expo-sqlite": "export const openDatabaseAsync = globalThis.openOrderFlowTestSqlite",
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (Object.hasOwn(modules, specifier))
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier] ?? "")}` }
      const deviceSource = context.parentURL?.includes("/src/data/")
      const resolved = deviceSource && specifier.startsWith(".") ? `${specifier}.ts` : specifier
      return next(resolved, context)
    },
  })
  t.after(() => {
    hooks.deregister()
    Reflect.deleteProperty(globalThis, "__DEV__")
    Reflect.deleteProperty(globalThis, "openOrderFlowTestSqlite")
    unlinkSync(path)
    rmdirSync(directory)
  })

  const moduleUrl = new URL("../src/data/device.ts", import.meta.url)
  const device: typeof import("../src/data/device.ts") = await import(moduleUrl.href)
  const alice = { login: "picker-a", token: "session-a", expiresAt: new Date().toISOString() }
  const bob = { ...alice, login: "picker-b", token: "session-b" }
  const siteId = randomUUID()
  const workId = randomUUID()
  const tail = `work/${workId}/lines/${randomUUID()}/picks`
  const payload = { expectedVersion: 2, pickedEach: 1 }
  const target = { login: alice, siteId, item: workId }
  const outgoing: string[] = []
  let committed: Receipt | undefined
  let commitBeforeDisconnect = false
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get("Authorization"), "Bearer session-a")
    const path = new URL(url).pathname
    outgoing.push(path)
    if (path.endsWith("/picks")) {
      assert.deepEqual(JSON.parse(String(init.body)), payload)
      const operationId = headers.get("Idempotency-Key")
      assert(operationId)
      if (commitBeforeDisconnect)
        committed = {
          operationId,
          workId,
          revision: 3,
          status: "picking",
          type: "line.pick",
          committedAt: alice.expiresAt,
        }
      throw new Error("Injected disconnect")
    }
    if (path.endsWith("/reconciliation")) {
      assert.deepEqual(JSON.parse(String(init.body)), { tail, payload })
      const operationId = path.split("/").at(-2)
      return Response.json({ outcome: "closed_uncommitted", operationId, closedAt: alice.expiresAt })
    }
    assert.equal(path.split("/").at(-1), committed?.operationId)
    return Response.json(committed)
  })

  await assert.rejects(device.sendOperation({ ...target, tail, payload }), { message: "OFFLINE" })
  const pending = await device.readPending(device.siteScope(alice, siteId), workId)
  assert(pending)
  assert.equal(await device.prepareSignOut(alice), "cleared")
  const db = new DatabaseSync(path)
  db.prepare("UPDATE local_state SET json=json_set(json,'$.createdAt',?) WHERE item=?").run(
    Date.now() - 25 * 3600000,
    `pending:${workId}`,
  )
  db.close()
  moduleUrl.searchParams.set("restart", "1")
  const resumed: typeof device = await import(moduleUrl.href)
  assert.deepEqual(await resumed.listPending(bob, siteId), [])
  assert.deepEqual(await resumed.listPending(alice, randomUUID()), [])
  await assert.rejects(resumed.recover({ ...target, login: bob, operationId: pending.key }), {
    message: "OPERATION_UNAVAILABLE",
  })
  assert.equal(outgoing.length, 1)
  assert.deepEqual(await resumed.recover({ ...target, operationId: pending.key }), {
    outcome: "closed_uncommitted",
    operationId: pending.key,
    closedAt: alice.expiresAt,
  })
  assert.equal(outgoing[1], `/v1/sites/${siteId}/operations/${pending.key}/reconciliation`)
  assert.deepEqual(await resumed.listPending(alice, siteId), [])

  commitBeforeDisconnect = true
  await assert.rejects(resumed.sendOperation({ ...target, tail, payload }), { message: "OFFLINE" })
  assert(committed)
  moduleUrl.searchParams.set("restart", "2")
  const reopened: typeof device = await import(moduleUrl.href)
  assert.deepEqual(await reopened.recover({ ...target, operationId: committed.operationId }), {
    outcome: "committed",
    receipt: committed,
  })
  assert.deepEqual(await reopened.listPending(alice, siteId), [])
  assert.equal(outgoing.filter((path) => path.endsWith("/picks")).length, 2)
})
