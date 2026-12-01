import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import type { Server } from "node:http"
import type { z } from "zod"
import type { Database } from "../server/db.ts"
import { createApi } from "../server/http.ts"
import * as contract from "../shared/contracts.ts"

export const pwd = "OrderFlow-only acceptance credential!"
export const operation = () => randomUUID()
export async function listen(db: Database) {
  const api = createApi(db, { port: 0 })
  api.listen(0, "127.0.0.1")
  await once(api, "listening")
  const address = api.address()
  assert(address && typeof address !== "string")
  return { api, base: `http://127.0.0.1:${address.port}` }
}
export const close = (api: Server) =>
  new Promise<void>((resolve, reject) => api.close((error) => (error ? reject(error) : resolve())))
export type Call = {
  path: string
  token?: string
  payload?: unknown
  key?: string
  method?: string
  headers?: Record<string, string>
}
export async function call(base: string, input: Call) {
  const headers: Record<string, string> = { ...input.headers }
  if (input.token) headers.Authorization = `Bearer ${input.token}`
  if (input.payload !== undefined) headers["Content-Type"] = "application/json"
  if (input.key) headers["Idempotency-Key"] = input.key
  const response = await fetch(base + input.path, {
    headers,
    method: input.method ?? (input.payload === undefined ? "GET" : "POST"),
    body: input.payload === undefined ? undefined : JSON.stringify(input.payload),
  })
  const data: unknown = response.status === 204 ? undefined : await response.json()
  return { status: response.status, data }
}
export function ok<T>(response: Awaited<ReturnType<typeof call>>, schema: z.ZodType<T>, expected = 200) {
  assert.equal(response.status, expected, JSON.stringify(response.data))
  return schema.parse(response.data)
}
export function failure(response: Awaited<ReturnType<typeof call>>, status: number, code: string) {
  assert.equal(response.status, status, JSON.stringify(response.data))
  assert.equal(contract.errorBody.parse(response.data).code, code)
}
