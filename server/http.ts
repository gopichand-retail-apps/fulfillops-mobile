import { randomUUID } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { createServer as createTlsServer, type ServerOptions } from "node:https"
import { createDispatcher } from "./api.ts"
import type { Database } from "./db.ts"
import { allow, Failure } from "./failure.ts"

const limit = 64 * 1024
async function readBody(req: IncomingMessage): Promise<unknown> {
  allow(req.headers["content-type"]?.split(";")[0]?.trim() === "application/json", "UNSUPPORTED_MEDIA", 415)
  allow(Number(req.headers["content-length"] ?? 0) <= limit, "BODY_TOO_LARGE", 413)
  const chunks: Buffer[] = []
  let size = 0
  for await (const data of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data)
    size += chunk.length
    allow(size <= limit, "BODY_TOO_LARGE", 413)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"))
  } catch {
    throw new Failure(400, "INVALID_JSON")
  }
}
function send(res: ServerResponse, status: number, data?: unknown) {
  res.statusCode = status
  if (data !== undefined) {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.end(JSON.stringify(data))
  } else res.end()
}
class Limits {
  private windows = new Map<string, { till: number; count: number }>()
  private running = 0
  enter(key: string, allowance: number) {
    const now = Date.now()
    for (const [id, entry] of this.windows) if (entry.till <= now) this.windows.delete(id)
    let window = this.windows.get(key)
    if (!window) {
      allow(this.windows.size < 1024, "RATE_LIMITED", 429)
      window = { till: now + 60000, count: 0 }
      this.windows.set(key, window)
    }
    allow(window.count < allowance && this.running < 8, "RATE_LIMITED", 429)
    window.count++
    this.running++
    return () => {
      this.running--
    }
  }
}

type ApiOptions = { port: number; log?: boolean } & (
  | { https?: never }
  | { https: { host: string; tls: ServerOptions } }
)

export function createApi(db: Database, options: ApiOptions) {
  const ingress = new Limits()
  const identities = new Limits()
  const authed = new Limits()
  const dispatch = createDispatcher(db, {
    enterIdentity: () => identities.enter("auth", 24),
    enterStaff: (id) => authed.enter(id, 150),
  })
  const timeouts = { requestTimeout: 10000, headersTimeout: 6000, maxHeaderSize: 8192 }
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const started = performance.now()
    const correlationId = randomUUID()
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("X-Request-Id", correlationId)
    let finish: (() => void) | undefined
    try {
      const port = options.port || (req.socket.localPort ?? 0)
      allow(
        req.headers.host === (options.https?.host ?? `127.0.0.1:${port}`) &&
          !req.headers.origin &&
          !req.headers["sec-fetch-site"] &&
          !req.headers.forwarded &&
          !req.headers["x-forwarded-host"] &&
          !req.headers["x-forwarded-proto"],
        "ORIGIN_UNAVAILABLE",
        403,
      )
      allow(
        (req.headersDistinct.authorization?.length ?? 0) <= 1 &&
          (req.headersDistinct["idempotency-key"]?.length ?? 0) <= 1,
        "INVALID_HEADERS",
        400,
      )
      finish = ingress.enter("orderflow", 450)
      const { status, data } = await dispatch({
        method: req.method ?? "GET",
        uri: req.url ?? "",
        authorization: req.headers.authorization,
        idempotencyKey: req.headers["idempotency-key"],
        correlationId,
        body: () => readBody(req),
      })
      send(res, status, data)
    } catch (error) {
      const failure = error instanceof Failure ? error : new Failure(503, "SERVICE_UNAVAILABLE")
      if (failure.status === 429) res.setHeader("Retry-After", "60")
      if (failure.status === 413) res.setHeader("Connection", "close")
      send(res, failure.status, {
        code: failure.code,
        message: failure.code.replaceAll("_", " ").toLowerCase(),
        correlationId,
        fieldErrors: failure.fields,
        ...failure.context,
      })
    } finally {
      finish?.()
      if (options.log)
        console.log(
          JSON.stringify({
            correlationId,
            status: res.statusCode,
            durationMs: Math.round(performance.now() - started),
          }),
        )
    }
  }
  return options.https
    ? createTlsServer({ ...options.https.tls, ...timeouts, minVersion: "TLSv1.2" }, handle)
    : createServer(timeouts, handle)
}
