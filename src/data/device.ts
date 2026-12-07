import { randomUUID } from "expo-crypto"
import * as SecureStore from "expo-secure-store"
import { openDatabaseAsync } from "expo-sqlite"
import { z } from "zod"
import { type Reconciliation, receipt, reconciliation } from "../../shared/contracts"
import { ApiError, accessFailure, origin, request, sitePath } from "./client"

const loginSchema = z.object({ login: z.string(), token: z.string(), expiresAt: z.string() })
export type Login = z.infer<typeof loginSchema>
const sessionKey = "orderflow-session-v1"

export async function storedLogin() {
  const raw = await SecureStore.getItemAsync(sessionKey)
  if (!raw) return undefined
  const result = loginSchema.safeParse(JSON.parse(raw))
  return result.success ? result.data : undefined
}
export function storeLogin(login: Login) {
  return SecureStore.setItemAsync(sessionKey, JSON.stringify(login), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  })
}
export const forgetLogin = () => SecureStore.deleteItemAsync(sessionKey)

const pendingSchema = z.object({ key: z.uuid(), tail: z.string(), payload: z.unknown(), createdAt: z.number() })
export type Pending = z.infer<typeof pendingSchema>
export const replayUntil = (pending: Pick<Pending, "createdAt">) => pending.createdAt + 86400000
const database = async () => {
  const db = await openDatabaseAsync("orderflow-it-v1.db", { useNewConnection: true })
  await db.execAsync(
    "CREATE TABLE IF NOT EXISTS local_state (scope TEXT, item TEXT, json TEXT NOT NULL, PRIMARY KEY(scope,item));",
  )
  return db
}
export const userScope = (login: Login) => `${JSON.stringify([origin, login.login])}|`
export const siteScope = (login: Login, siteId: string) => userScope(login) + siteId

export async function getLocal(scope: string, item: string): Promise<unknown> {
  const db = await database()
  try {
    const row = await db.getFirstAsync<{ json: string }>(
      "SELECT json FROM local_state WHERE scope=? AND item=?",
      scope,
      item,
    )
    return row ? JSON.parse(row.json) : undefined
  } finally {
    await db.closeAsync()
  }
}
export async function saveLocal(scope: string, item: string, data: unknown) {
  const db = await database()
  try {
    await db.runAsync(
      `INSERT INTO local_state(scope,item,json) VALUES (?,?,?)
      ON CONFLICT(scope,item) DO UPDATE SET json=excluded.json`,
      scope,
      item,
      JSON.stringify(data),
    )
  } finally {
    await db.closeAsync()
  }
}
export async function prepareSignOut(login: Login, discardDrafts = false) {
  const prefix = userScope(login)
  const db = await database()
  try {
    if (!discardDrafts) {
      const draft = await db.getFirstAsync(
        "SELECT 1 FROM local_state WHERE substr(scope,1,?)=? AND item LIKE 'draft:%' LIMIT 1",
        prefix.length,
        prefix,
      )
      if (draft) return "draft"
    }
    await db.runAsync(
      "DELETE FROM local_state WHERE substr(scope,1,?)=? AND item NOT LIKE 'pending:%'",
      prefix.length,
      prefix,
    )
    return "cleared"
  } finally {
    await db.closeAsync()
  }
}

export async function clearReadCache() {
  const db = await database()
  try {
    await db.runAsync("DELETE FROM local_state WHERE item LIKE 'cache:%'")
  } finally {
    await db.closeAsync()
  }
}

export async function readPending(scope: string, item: string) {
  const raw = await getLocal(scope, `pending:${item}`)
  return raw === undefined ? undefined : pendingSchema.parse(raw)
}

export async function listPending(login: Login, siteId: string) {
  const db = await database()
  try {
    const rows = await db.getAllAsync<{ item: string; json: string }>(
      "SELECT item,json FROM local_state WHERE scope=? AND item LIKE 'pending:%'",
      siteScope(login, siteId),
    )
    return rows
      .map((row) => {
        const { key, createdAt } = pendingSchema.parse(JSON.parse(row.json))
        return { item: row.item.slice("pending:".length), pending: { key, createdAt } }
      })
      .sort((a, b) => a.pending.createdAt - b.pending.createdAt)
  } finally {
    await db.closeAsync()
  }
}

type Target = { login: Login; siteId: string; item: string }

async function settle(target: Target, pending: Pending, committed: boolean) {
  const scope = siteScope(target.login, target.siteId)
  const db = await database()
  try {
    await db.withExclusiveTransactionAsync(async (tx) => {
      const result = await tx.runAsync(
        "DELETE FROM local_state WHERE scope=? AND item=? AND json_extract(json,'$.key')=?",
        scope,
        `pending:${target.item}`,
        pending.key,
      )
      if (result.changes && committed && pending.tail.endsWith("/picks")) {
        await tx.runAsync("DELETE FROM local_state WHERE scope=? AND item=?", scope, `draft:${target.item}`)
      }
    })
  } finally {
    await db.closeAsync()
  }
}

function deliver({ login, siteId }: Target, pending: Pending) {
  return request(sitePath(siteId, pending.tail), receipt, {
    token: login.token,
    key: pending.key,
    payload: pending.payload,
  })
}

function definitiveRejection(error: unknown) {
  return error instanceof ApiError && [400, 409, 413, 415, 422].includes(error.status) && error.code !== "UNKNOWN"
}

export async function sendOperation(
  options: Target & {
    tail: string
    payload: unknown
  },
) {
  const scope = siteScope(options.login, options.siteId)
  const pending = {
    key: randomUUID(),
    tail: options.tail,
    payload: options.payload,
    createdAt: Date.now(),
  }
  const db = await database()
  try {
    const inserted = await db.runAsync(
      "INSERT INTO local_state(scope,item,json) VALUES (?,?,?) ON CONFLICT(scope,item) DO NOTHING",
      scope,
      `pending:${options.item}`,
      JSON.stringify(pending),
    )
    if (!inserted.changes) throw new ApiError("OPERATION_PENDING")
  } finally {
    await db.closeAsync()
  }
  try {
    const result = await deliver(options, pending)
    if (result.operationId !== pending.key) throw new ApiError("OPERATION_UNAVAILABLE")
    await settle(options, pending, true)
    return result
  } catch (error) {
    if (definitiveRejection(error) || accessFailure(error) === "action") await settle(options, pending, false)
    throw error
  }
}

export async function recover(target: Target & { operationId: string }): Promise<Reconciliation> {
  const { login, siteId, item } = target
  // Reload from the authenticated account and site instead of accepting a caller-supplied command body.
  const pending = await readPending(siteScope(login, siteId), item)
  if (!pending || pending.key !== target.operationId) throw new ApiError("OPERATION_UNAVAILABLE")
  const path = sitePath(siteId, `operations/${pending.key}`)
  if (Date.now() < replayUntil(pending)) {
    let committed: Awaited<ReturnType<typeof deliver>> | undefined
    try {
      committed = await request(path, receipt, { token: login.token })
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "RECEIPT_UNAVAILABLE") throw error
      if (Date.now() < replayUntil(pending)) {
        try {
          committed = await deliver(target, pending)
        } catch (error) {
          if (!definitiveRejection(error)) throw error
        }
      }
    }
    if (committed) {
      if (committed.operationId !== pending.key) throw new ApiError("OPERATION_UNAVAILABLE")
      await settle(target, pending, true)
      return { outcome: "committed", receipt: committed }
    }
  }
  const result = await request(`${path}/reconciliation`, reconciliation, {
    token: login.token,
    payload: { tail: pending.tail, payload: pending.payload },
  })
  const key = result.outcome === "committed" ? result.receipt.operationId : result.operationId
  if (key !== pending.key) throw new ApiError("OPERATION_UNAVAILABLE")
  await settle(target, pending, result.outcome === "committed")
  return result
}
