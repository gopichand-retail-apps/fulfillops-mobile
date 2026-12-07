# Federated Staff Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff sign in to OrderFlow with Google, Microsoft, Apple or Facebook through Supabase Auth. The API verifies the issuer token on every request and maps the verified issuer and subject to an existing staff ID. The stale architecture opening and the README lead capture are fixed in the same change.

**Architecture:** The bearer is the issuer's access token. `server/identity/issuer.ts` verifies signature, issuer, audience, role and expiry against a cached key set. `identity_link` (migration 005) maps issuer and subject to `person.id`. A verified request upserts a `staff_session` row keyed by the issuer session, so the existing grant locks, queue scoping and replay paths do not change. The Expo client signs in through the system browser with PKCE and keeps tokens behind a stable session handle, so a token refresh never changes cache keys.

**Tech Stack:** TypeScript on Node 24.15.0 (`node:crypto`, `node:test`), PostgreSQL 18 on 127.0.0.1:5763, Zod 4, Expo 58 / React Native 0.88, `expo-web-browser`, `expo-secure-store`, `expo-crypto`. No new server dependency.

**Spec:** `docs/superpowers/specs/2026-12-06-federated-staff-login-design.md`. Brief: `reports/mobile-implementation/final/OrderFlow.md` in the Retail Apps workspace.

## Global Constraints

- Only `E:\New repos for portfolio\Retail apps\Retail-Mobile-apps\OrderFlow` is writable. Other apps, shared instructions and shared migrations are read-only. No commit, push or publish unless the user asks; leave changes in the working tree for review.
- Run every check with workspace Node 24.15.0: `$env:PATH = "E:\New repos for portfolio\Retail apps\.tools\node-v24.15.0-win-x64;$env:PATH"`. The shell default is 22.13.1 and must not be used. Use `npm.cmd` in PowerShell.
- Ports: API 5761, Metro 5762, PostgreSQL 5763, all on 127.0.0.1. Probe first with `node ..\..\scripts\check-ports.mjs 5761 5762 5763`. Never stop a listener this work did not start.
- Emulator: `OrderFlow_IT_API35` on `emulator-5596`. Run `adb -s emulator-5596 emu avd name` before use. Do not touch `emulator-5590` (RetailPulse) or `emulator-5594` (ShopSense).
- Synthetic data only. Incremental spend is $0. No external account, Supabase project, provider registration, Neon database, store upload or signing action. Live provider checks stay documented as pending owner verification.
- Secrets stay server-side: DSNs, provider secrets, the issuer service-role key and operator credentials. The mobile build carries only its callback scheme, public issuer URL and publishable key. The API process must refuse to start when `ORDERFLOW_ISSUER_SERVICE_KEY` is in its environment.
- Provider ids are exactly `google`, `azure`, `apple`, `facebook`. The callback is `<scheme>://auth/callback`, where scheme is the release package ID, `orderflow-it` or `orderflow-dev`.
- Auth modes are exclusive. `ORDERFLOW_AUTH_MODE=federated` disables `POST /v1/sessions` and `POST /v1/invitation-redemptions` with 404 `ROUTE_UNAVAILABLE`. Mode `it` rejects JWT bearers. Matching email or display name never links an account or grants access.
- Schema version becomes 5. Migration 005 is additive except one relaxed constraint, `person.password_hash` becomes nullable. IT sessions stay 12 hours total and 30 minutes idle.
- Keep manual fulfillment separate from inventory movement and refund authority. Add no stock or payment table.
- Coverage gates stay at 90% lines, branches and functions over `server/identity/*.ts`, `server/work/*.ts` and `shared/contracts.ts`. Do not lower them.
- Pure client modules in `src/auth/` import siblings and `shared/contracts` with explicit `.ts` extensions and import no `react-native` or `expo-*` module except in `src/auth/native.ts`, so `node:test` can load them.
- The local issuer fixture emulates Supabase Auth's documented endpoint shapes (`/authorize`, `/token?grant_type=pkce|refresh_token`, `/logout`, `/.well-known/jwks.json`, admin users). A fixture pass is local evidence only and says nothing about live provider behavior.
- Report local tests, installed-device runs, hosted environments and Play-track evidence separately. Report failures and unrun checks as they are.

## Review Focus

Input classes the spec implies but no single feature task would otherwise exercise. Each has a named test in the task that owns the code.

1. **A publishable-key or anonymous token used as a bearer.** A token with `role: "anon"` or `is_anonymous: true` must get 401. Owner: Task 3, `rejects anonymous and non-authenticated tokens`.
2. **A valid token reused after sign-out.** The access token lives up to an hour. It must get 401 after `DELETE /v1/sessions/current`. Owner: Task 4, `a signed-out session cannot be revived by its token`.
3. **A still-valid token after 31 idle minutes.** It must not silently restore the session. Owner: Task 4, `idle federated session needs a new sign-in`.
4. **An unknown subject whose email equals a staff login ID.** Login IDs may look like emails. It must get 401 `IDENTITY_NOT_LINKED` and create no person, link or session row. Owner: Task 4, `unknown subject with a matching email gets nothing`.
5. **The key-set endpoint down.** It must give 503 `IDENTITY_UNAVAILABLE` with a cold cache, so the client does not treat an outage as a lost session, and must keep working from a warm cache within its lifetime. Owner: Task 3, `key set outage is 503 cold and tolerated warm`.

---

### Task 0: Environment and baseline

**Files:** none changed.

- [ ] **Step 1: Select Node and probe ports.** Prepend the workspace Node to `PATH`, then run `node --version` (expect `v24.15.0`) and `node ..\..\scripts\check-ports.mjs 5761 5762 5763` from the OrderFlow root. Record which ports are occupied. Do not stop any listener.
- [ ] **Step 2: Start the dedicated cluster if it is not running.** Run `.\tools\local-db.ps1 -PgBin .\.local\pg-tools\bin`. It starts PostgreSQL on 5763 only if the port is free, then migrates the IT and test databases. Expect `OrderFlow schema 4 ready.` for both.
- [ ] **Step 3: Baseline gates.** Run `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check` and `npm.cmd test`. Expect typecheck, lint and format clean, and 11 tests passing, 0 failing. Save the counts for the evidence entry. If anything fails before any change, stop and report it.
- [ ] **Step 4: Confirm the checkout.** `git status --short --branch` shows branch `feature/orderflow-exception-codes-and-operator-docs` at `6293eba` with only the two files under `docs/superpowers/` untracked.

---

### Task 1: Authentication mode configuration that fails closed

**Files:**
- Create: `server/identity/auth-config.ts`
- Test: `tests/auth-config.test.ts`

**Interfaces:**
- Produces: `export type AuthConfig = { mode: "it" } | { mode: "federated"; issuer: string; audience: string; jwksUrl: string }` and `export function loadAuthConfig(env: NodeJS.ProcessEnv): AuthConfig`. Throws `Error` with a message that names the missing variable and never echoes a value.

- [ ] **Step 1: Write the failing test `tests/auth-config.test.ts`.** Cases with explicit expected values:
  - `{ ORDERFLOW_ENV: "it" }` returns `{ mode: "it" }`. `{ ORDERFLOW_ENV: "test", ORDERFLOW_AUTH_MODE: "it" }` returns `{ mode: "it" }`.
  - Complete federated env (`ORDERFLOW_AUTH_MODE=federated`, `ORDERFLOW_AUTH_ISSUER=https://abcd.supabase.co/auth/v1`, `ORDERFLOW_AUTH_AUDIENCE=authenticated`, `ORDERFLOW_AUTH_JWKS_URL=https://abcd.supabase.co/auth/v1/.well-known/jwks.json`, `ORDERFLOW_ENV=staging`) returns those three values unchanged.
  - Each of the three required variables removed in turn throws. `ORDERFLOW_AUTH_MODE` absent with any `ORDERFLOW_AUTH_*` variable present throws. `ORDERFLOW_AUTH_MODE` absent with `ORDERFLOW_ENV` `staging` or `production` throws. Unknown mode `"password"` throws.
  - Mode `it` with any issuer variable present throws.
  - `http://` issuer throws unless the host is `127.0.0.1` and `ORDERFLOW_ENV` is `it`, `test` or `rehearsal`. Issuer with a query, fragment or credentials throws. A JWKS URL on a different origin than the issuer throws.
  - `ORDERFLOW_ISSUER_SERVICE_KEY` present in any mode throws.
- [ ] **Step 2: Run it and see it fail.** `node --env-file=.local/test.env --test tests/auth-config.test.ts`. Expect failure: module not found.
- [ ] **Step 3: Implement `loadAuthConfig`** with the rules above. Use `URL.parse` and compare `origin`, as `tools/release-profile.mjs` does.
- [ ] **Step 4: Run the test.** Expect all cases pass. Then `npm.cmd run typecheck`.

---

### Task 2: Migration 005 and its rehearsed rollback

**Files:**
- Create: `migrations/005-identity-link.sql`, `migrations/rollback/005-identity-link.down.sql`
- Modify: `server/schema.ts` (append `"005-identity-link.sql"`)
- Test: `tests/identity-migration.test.ts`

**Interfaces:**
- Produces: table `identity_link (issuer text, subject text, person_id uuid, linked_at timestamptz)` with primary key `(issuer, subject)` and unique `(issuer, person_id)`. `orderflow_app` gets `SELECT` on it and `UPDATE (expires_at)` on `staff_session`. `person.password_hash` is nullable. `schemaVersion` is 5.
- The SQL files use unqualified table names so the test can run them inside a scratch schema.

- [ ] **Step 1: Write the failing test `tests/identity-migration.test.ts`** on the owner connection, inside one transaction that always rolls back. It creates schema `rehearsal_005`, sets `search_path` to it, creates `person`, `staff_session` and `site` copies with `CREATE TABLE ... (LIKE public.<table> INCLUDING ALL)`, inserts one person with a password hash, and runs 005 up. Assertions:
  - `identity_link` accepts one row. A second row with the same `(issuer, subject)` fails with code `23505`. A second subject for the same `(issuer, person_id)` fails with `23505`. An `issuer` of `"javascript:x"` fails the check constraint.
  - `has_table_privilege('orderflow_app','identity_link','INSERT')` is false and `'SELECT'` is true. `has_column_privilege('orderflow_app','staff_session','expires_at','UPDATE')` is true.
  - A person with `password_hash` NULL inserts.
  - The original person row is byte-identical before and after.
  - Down on a schema with no passwordless person removes `identity_link` and restores `NOT NULL`. Down on a schema that holds a passwordless person fails with `23502` and leaves `identity_link` in place (the documented forward-recovery boundary).
  - Against the real test database: `SELECT max(version) FROM schema_migrations` is 5, and `migrate()` run twice changes nothing (same rows, same checksums).
- [ ] **Step 2: Run it and see it fail.** Expect: file not found or version 4.
- [ ] **Step 3: Write the two SQL files** per the interface above. The down script drops the table, revokes the column grant and sets `NOT NULL`.
- [ ] **Step 4: Apply and run.** `node --env-file=.local/test.env server/migrate.ts` and `npm.cmd run migrate` (expect `OrderFlow schema 5 ready.` twice), then the test file. Expect pass.
- [ ] **Step 5: Regression.** `npm.cmd test`. Expect the original 11 tests plus the new files pass. `readyz` still reports ok because it compares against `schemaVersion`.

---

### Task 3: Local issuer fixture and token verifier

**Files:**
- Create: `tests/issuer-fixture.ts`, `server/identity/issuer.ts`
- Test: `tests/issuer-verify.test.ts`

**Interfaces:**
- Produces (`server/identity/issuer.ts`):
  ```ts
  export type Verified = { issuer: string; subject: string; sessionId: string; expiresAt: Date }
  export type Verifier = (token: string) => Promise<Verified>
  export function createVerifier(
    config: Extract<AuthConfig, { mode: "federated" }>,
    options?: { now?: () => number; fetch?: typeof fetch },
  ): Verifier
  ```
  Every rejection is `new Failure(401, "UNAUTHENTICATED")`, except an unreachable key set with no cached key, which is `new Failure(503, "IDENTITY_UNAVAILABLE")`.
- Produces (`tests/issuer-fixture.ts`):
  ```ts
  export type Issuer = {
    url: string                      // http://127.0.0.1:<port>/auth/v1, also the `iss` claim
    jwksUrl: string
    publishableKey: string
    serviceKey: string
    jwksRequests: number
    nextLogin?: string               // email the next authorize call signs in
    behavior: "approve" | "cancel"
    users: Map<string, { subject: string; email: string; banned: boolean }>
    provision(email: string): { subject: string }
    mint(claims?: Partial<Claims>, options?: { kid?: string; alg?: "ES256" | "HS256" | "none" }): string
    rotateKey(): void
    ban(email: string): void
    close(): Promise<void>
  }
  export function startIssuer(options?: { accessTtlSeconds?: number; providers?: string[]; port?: number }): Promise<Issuer>
  ```
  Endpoints: `GET /auth/v1/.well-known/jwks.json`; `GET /auth/v1/authorize` (needs `provider`, `redirect_to`, `code_challenge`, `code_challenge_method=s256`; unknown provider is 400; `behavior: "cancel"` redirects with `error=access_denied`; an email not in `users` redirects with `error=server_error&error_code=signup_disabled` and **creates no user**; otherwise redirects to `redirect_to?code=<single-use>`); `POST /auth/v1/token?grant_type=pkce` (`apikey` header must equal `publishableKey`; verifies the S256 challenge; single use; body `auth_code`, `code_verifier`); `POST /auth/v1/token?grant_type=refresh_token` (rotates the refresh token, reuse of an old one is 400 `invalid_grant`, a banned user is 400); `POST /auth/v1/logout`; admin `POST /auth/v1/admin/users` and `GET /auth/v1/admin/users/:id` (service key as Bearer). Access tokens are ES256 with `iss`, `aud: "authenticated"`, `sub`, `session_id` (UUID), `role: "authenticated"`, `exp`.

- [ ] **Step 1: Write the failing test `tests/issuer-verify.test.ts`** against `startIssuer()`, closing it in `t.after`. Cases:
  - `accepts a valid token`: result equals `{ issuer: issuer.url, subject, sessionId, expiresAt }` for the minted claims.
  - `rejects every malformed token`: `alg: "none"`, HS256 signed with the public key bytes as the secret (algorithm confusion), wrong `iss`, wrong `aud`, `exp` one second in the past, `nbf` one minute ahead, missing `session_id`, non-UUID `session_id`, empty `sub`, payload altered after signing, a token over 4096 bytes, and the strings `""`, `"a.b"`, `"a.b.c.d"`. All are `Failure` with status 401.
  - `rejects anonymous and non-authenticated tokens`: `role: "anon"`, `role: "service_role"` and `is_anonymous: true` are 401.
  - `follows key rotation once`: after `rotateKey()`, a token from the new key verifies and `jwksRequests` rose by exactly 1. A token with an unknown `kid` is 401, and 20 such tokens in a row cause at most 1 further key-set request.
  - `key set outage is 503 cold and tolerated warm`: with a closed issuer and a fresh verifier, a validly signed token is `Failure(503, "IDENTITY_UNAVAILABLE")`. With a verifier that has already verified one token, then closing the issuer, a second token from the same key still verifies within the cache lifetime of 10 minutes (injected `now`).
- [ ] **Step 2: Run it and see it fail.** Expect: modules not found.
- [ ] **Step 3: Implement the fixture.** Generate the key with `generateKeyPairSync("ec", { namedCurve: "P-256" })`, publish it as JWK with a `kid`, sign with `dsaEncoding: "ieee-p1363"`.
- [ ] **Step 4: Implement `createVerifier`.** Accept only `alg: "ES256"` and `RS256` headers. Import the JWK with `createPublicKey({ key, format: "jwk" })`. Cache the key set for 10 minutes. Refetch at most once per 30 seconds when a `kid` is unknown. Use a 2 second fetch timeout. Allow 0 seconds of clock skew. Require `role === "authenticated"` and reject `is_anonymous === true`. Cap the token at 4096 bytes.
- [ ] **Step 5: Run the test.** Expect pass. Then `npm.cmd run typecheck` and `npm.cmd run lint`.

---

### Task 4: Federated session binding in the API

**Files:**
- Modify: `server/identity/session.ts`, `server/api.ts`, `server/http.ts`, `server/main.ts`, `server/hosted.ts`, `shared/contracts.ts`, `tests/http-fixture.ts`, `tests/boundary-fixture.ts`
- Test: `tests/federated-session.test.ts`

**Interfaces:**
- Consumes: `AuthConfig`, `loadAuthConfig` (Task 1); `createVerifier`, `Verified` (Task 3); `identity_link` (Task 2).
- Produces:
  - `session.ts`: `export type Actor = { id: string; sessionId: string; kind: "it" | "federated" }`; `export type Authenticator = { mode: "it" } | { mode: "federated"; verify: Verifier }`; `authenticate(db: Database, authorization: string | undefined, auth: Authenticator): Promise<Actor>`; `describeSession(db: Database, actor: Actor): Promise<{ loginId: string; personId: string; expiresAt: string }>`.
  - `shared/contracts.ts`: `export const identity = z.object({ loginId: z.string(), personId: uuid, expiresAt: stamp })`.
  - Route `GET /v1/sessions/current` returns 200 with `identity`.
  - `createApi(db, options)` gains `auth?: AuthConfig` (default `{ mode: "it" }`); `createDispatcher(db, admission, auth: Authenticator)`.
  - `tests/http-fixture.ts`: `listen(db: Database, auth?: AuthConfig)`. `tests/boundary-fixture.ts`: `harness(t, options?: { auth?: AuthConfig })`, and the returned `restart(auth?: AuthConfig)` restarts the listener in the given mode.
- Federated authenticate: bearer must match `Bearer <jwt>` with three base64url segments. After `verify`, run one statement that inserts a `staff_session` row (`digest = digest(issuer + "|" + sessionId)`, `expires_at = now + 12 hours`) only when an `identity_link` row and an enabled person exist, and on conflict touches `last_seen_at` only when the row is the same person, unexpired and seen within 30 minutes. No row returned: if no link exists, throw `Failure(401, "IDENTITY_NOT_LINKED")`; otherwise `Failure(401, "UNAUTHENTICATED")`. Never insert a person or link.
- Sign-out for a federated actor sets `expires_at = clock_timestamp()` instead of deleting, so the unexpired token cannot recreate the row.
- In federated mode `POST /v1/sessions` and `POST /v1/invitation-redemptions` are 404 `ROUTE_UNAVAILABLE`. In `it` mode a JWT-shaped bearer is 401. `signIn` treats a NULL `password_hash` as failing (`INVALID_CREDENTIALS`).
- `main.ts` and `hosted.ts` pass `auth: loadAuthConfig(process.env)`; a thrown config error stops start-up through the existing failure path.

- [ ] **Step 1: Write the failing test `tests/federated-session.test.ts`.** Setup helper: start `startIssuer()`, create a business and one IT picker through the existing harness, link the picker's person to a provisioned subject with a direct owner `INSERT INTO identity_link`, restart the API with `{ mode: "federated", issuer: issuer.url, audience: "authenticated", jwksUrl: issuer.jwksUrl }`. Cases:
  - `a linked subject reads its own sites`: `GET /v1/sites` with the minted token returns the picker's site and roles `["picker"]`. `GET /v1/sessions/current` returns the picker's original `loginId` and `personId`.
  - `unknown subject with a matching email gets nothing`: mint a token for a new subject, provision an issuer user whose email equals the picker's login ID, call `GET /v1/sites` and `/v1/sessions/current`. Expect 401 `IDENTITY_NOT_LINKED`. Counts of `person`, `identity_link` and `staff_session` rows are identical before and after.
  - `a signed-out session cannot be revived by its token`: `DELETE /v1/sessions/current` is 204, then the same token on `GET /v1/sites` is 401 `UNAUTHENTICATED`. A new `session_id` for the same subject works again.
  - `idle federated session needs a new sign-in`: set `last_seen_at` 31 minutes back through the owner connection. The same unexpired token is 401. A token with a new `session_id` is 200.
  - `expired and revoked`: `exp` in the past is 401. After the owner revokes the membership, the token is still authenticated but `GET /v1/sites/<site>/work` is 404 `SCOPE_UNAVAILABLE`.
  - `modes are exclusive`: in federated mode `POST /v1/sessions` and `POST /v1/invitation-redemptions` are 404 `ROUTE_UNAVAILABLE`, and an opaque 43-character token is 401. In `it` mode a minted JWT is 401.
  - `a passwordless person cannot sign in with a password` (restart in `it` mode): `POST /v1/sessions` for a person inserted with NULL `password_hash` is 401 `INVALID_CREDENTIALS`.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement.** Change only what the interfaces list. Do not alter `authorize`, the grant-lock function or `server/work/`.
- [ ] **Step 4: Run it, then the full suite.** `node --env-file=.local/test.env --test tests/federated-session.test.ts`, then `npm.cmd test`. Expect every earlier test unchanged and passing, since `it` mode is the default.
- [ ] **Step 5: Start-up check.** With `ORDERFLOW_AUTH_MODE=federated` and no issuer variables, `node --env-file=.local/connection.env server/main.ts` exits with code 1 and prints no secret. Do this only on a free port 5761; if 5761 is occupied, record the start-up check as covered by `tests/auth-config.test.ts` instead.

---

### Task 5: Operator-only enrollment and linking

**Files:**
- Create: `server/identity/issuer-admin.ts`
- Modify: `server/identity/operator.ts`, `tools/operator.ts`
- Test: `tests/federated-operator.test.ts`

**Interfaces:**
- Produces (`operator.ts`):
  ```ts
  export function enrollStaff(db: Database, o: { siteId: string; loginId: string; roles: Role[] }): Promise<{ personId: string }>
  export function linkIdentity(db: Database, o: { loginId: string; issuer: string; subject: string }): Promise<{ personId: string }>
  export function unlinkIdentity(db: Database, o: { loginId: string; issuer: string }): Promise<void>
  ```
  `enrollStaff` rejects an `owner` role (`OWNER_GRANT_REQUIRES_RECOVERY`, 403), requires the site to exist (`SCOPE_UNAVAILABLE`, 404), creates a passwordless person when none exists, and refuses an existing unrevoked membership (`ENROLLMENT_EXISTS`, 409). `linkIdentity` needs an existing enabled person (`SCOPE_UNAVAILABLE`, 404), refuses a taken `(issuer, subject)` with `IDENTITY_ALREADY_LINKED` (409) and a second subject for the same person on that issuer with `PERSON_ALREADY_LINKED` (409). `unlinkIdentity` deletes the link and the person's sessions in one transaction.
- Produces (`issuer-admin.ts`):
  ```ts
  export type IssuerAdmin = { baseUrl: string; serviceKey: string }
  export function provisionIssuerUser(admin: IssuerAdmin, email: string): Promise<{ subject: string }>
  export function confirmIssuerUser(admin: IssuerAdmin, subject: string): Promise<void>
  ```
  `provisionIssuerUser` creates a confirmed user and never enables sign-up. `confirmIssuerUser` throws unless the user exists, has a confirmed email and is not banned.
- CLI actions added to `tools/operator.ts`: `enroll-staff <site> <login> <roles>`, `provision-issuer <email>`, `link-identity <login> <subject>` (calls `confirmIssuerUser` first, then `linkIdentity`), `unlink-identity <login>`. Issuer and admin values come from `ORDERFLOW_AUTH_ISSUER`, `ORDERFLOW_AUTH_ADMIN_URL` and `ORDERFLOW_ISSUER_SERVICE_KEY` in `.local/operator.env` only. Output never prints the service key.

- [ ] **Step 1: Write the failing test `tests/federated-operator.test.ts`** with the issuer fixture and a fresh business per test:
  - `enrolls a passwordless person with grants and links it`: `enrollStaff` for roles `["picker"]`; owner SQL shows `person.password_hash IS NULL`, one `membership` row with roles `{picker}`, then `linkIdentity` returns the same `personId` and `identity_link` holds exactly one row for it.
  - `an existing password staff keeps its identity when linked`: invite and redeem through the API, record `person.id`, link, assert `person.id`, `login_id` and `password_hash` are unchanged and the password sign-in still works in `it` mode.
  - `refuses duplicates`: the same subject for a second person is `IDENTITY_ALREADY_LINKED`; a second subject for the same person is `PERSON_ALREADY_LINKED`; a missing or disabled person is 404; an `owner` role is 403. Row counts do not change after each refusal.
  - `confirmIssuerUser`: passes for a provisioned user, throws for an unknown id and for `issuer.ban(email)`. `provisionIssuerUser` returns the fixture's subject and `issuer.users.size` rises by 1 only for this call.
  - `unlink ends the sessions`: link, authenticate once in federated mode (a `staff_session` row exists), unlink, and the same token is 401 `IDENTITY_NOT_LINKED` with zero sessions left for the person.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement.** Use `transact` and the existing `allow` and `Failure` style. Add the CLI branches and extend the usage message.
- [ ] **Step 4: Run the test, typecheck and lint.** Expect pass.

---

### Task 6: Server-side acceptance for recovery and revocation

**Files:**
- Test: `tests/federated-recovery.test.ts`

**Interfaces:**
- Consumes: harness `staff`, `at`, `release`, `restart(auth)` (Task 4); `linkIdentity` (Task 5); `startIssuer` (Task 3).

- [ ] **Step 1: Write the test.** Both scenarios use the real database and read results independently with the owner connection.
  - `a pre-enrolled picker changes sign-in method and recovers a lost pick`: a supervisor releases an order; a picker (password session) claims it and sends one pick with a known operation key; the reply is treated as lost. Link the picker to a subject, restart in federated mode, and mint a token for that subject. The picker opens the site queue (`GET /v1/sites/<site>/work` lists the order) and replays the same key and body. Expect the original receipt, deep-equal to the first reply. Independent SQL: `work_line.picked_units = 1`, exactly one `work_event` with type `line.pick`, exactly one `operation_receipt` row for the key, and `work_event.actor` equals the picker's `person.id` from before the link. A different body for the key is 409 `IDEMPOTENCY_MISMATCH`.
  - `revoking the site clears an open queue and blocks replay`: with the same setup, the picker has the queue loaded and a second pick pending after a lost reply. The owner revokes the picker's membership. The next queue read is 404 `SCOPE_UNAVAILABLE`, the receipt read is 404 `SCOPE_UNAVAILABLE`, and replaying the pending key is 404 `SCOPE_UNAVAILABLE`. Independent SQL after the revocation and a retry: the original pick is still the only `line.pick` event, one receipt for the first key, no row in `operation_receipt` for the unsent second key, no `operation_closure` row, `picked_units` unchanged, and the first event's `actor` is still the original person ID.
  - `identity changes do not touch fulfillment tables`: no public base table name matches `/stock|inventory|payment|refund|ledger/`, and `identity_link` is the only table that exists beyond those created by migrations 001 to 004 (compare against the `CREATE TABLE` statements in those files). The recovery scenarios above leave `work`, `work_line` and `claim` row counts exactly as the supervisor and picker actions made them.
- [ ] **Step 2: Run it.** Expect pass without further product code. If an assertion fails, the failure is a product defect in Task 4 or 5; fix it there with its own failing test first.
- [ ] **Step 3: Full suite and coverage.** `npm.cmd test` and `npm.cmd run coverage`. Expect all pass and every metric at or above 90% over the configured scope. If a new identity file falls short, add the missing case to the owning task's test file, never lower a gate.

---

### Task 7: Client sign-in core (pure modules)

**Files:**
- Create: `src/auth/config.ts`, `src/auth/pkce.ts`, `src/auth/flow.ts`, `src/auth/broker.ts`
- Test: `tests/client-auth.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // config.ts
  export const providerIds = ["google", "azure", "apple", "facebook"] as const
  export type Provider = (typeof providerIds)[number]
  export type PublicAuth = { issuer: string; publishableKey: string; providers: Provider[]; callback: string }
  export class AuthConfigError extends Error {}
  export function readPublicAuth(
    env: Record<string, string | undefined>,
    scheme: string,
    options?: { allowLoopback?: boolean },   // true only for tests and debug builds; permits http://127.0.0.1 issuers
  ): PublicAuth | undefined
  // pkce.ts
  export type PkceDeps = { randomBytes(n: number): Uint8Array; sha256Base64Url(input: string): Promise<string> }
  export function makeVerifier(deps: PkceDeps): string
  export function challengeFor(verifier: string, deps: PkceDeps): Promise<string>
  // flow.ts
  export type Tokens = { accessToken: string; refreshToken: string; expiresAt: number }   // epoch seconds
  export type Browser = (url: string, callback: string) => Promise<{ type: "success"; url: string } | { type: "cancel" }>
  export type FlowDeps = PkceDeps & { fetch: typeof fetch; browser: Browser; now(): number }
  export type SignInResult =
    | { status: "signed-in"; tokens: Tokens }
    | { status: "cancelled" }
    | { status: "denied"; reason: "signup_disabled" | "provider_error" }
  export function signInWithProvider(cfg: PublicAuth, provider: Provider, deps: FlowDeps): Promise<SignInResult>
  export class RefreshRejected extends Error {}
  export function refreshTokens(cfg: PublicAuth, refreshToken: string, deps: FlowDeps): Promise<Tokens>
  export function endIssuerSession(cfg: PublicAuth, accessToken: string, deps: FlowDeps): Promise<void>
  // broker.ts
  export type TokenStore = { read(): Promise<string | undefined>; write(value: string): Promise<void>; clear(): Promise<void> }
  export type Broker = {
    begin(handle: string, tokens: Tokens): Promise<void>
    bearer(handle: string, options?: { force?: boolean }): Promise<string>
    end(handle: string): Promise<Tokens | undefined>
  }
  export const federatedHandle: () => string      // "fed:" + UUID; never matches the 43-character IT token pattern
  export const isHandle: (token: string) => boolean
  export function createBroker(deps: { store: TokenStore; cfg: PublicAuth; flow: FlowDeps }): Broker
  ```
  `readPublicAuth` returns `undefined` when `EXPO_PUBLIC_ORDERFLOW_AUTH_MODE` is not `federated` and no auth variable is set. In federated mode it requires `EXPO_PUBLIC_ORDERFLOW_AUTH_ISSUER` (https, or `http://127.0.0.1` only when `options.allowLoopback` is true), `EXPO_PUBLIC_ORDERFLOW_AUTH_PUBLISHABLE_KEY` (rejecting `sb_secret_` and a JWT whose role is `service_role`), and `EXPO_PUBLIC_ORDERFLOW_AUTH_PROVIDERS` (comma list, every id known, at least one). Anything else throws `AuthConfigError`. It never returns a partial configuration.
  `bearer` refreshes when the access token is within 60 seconds of expiry or `force` is set, shares one in-flight refresh between concurrent callers, and throws `ApiError("UNAUTHENTICATED", 401)` after `RefreshRejected` (clearing the store) but `ApiError("OFFLINE")` on a network or 5xx failure (keeping the store).

- [ ] **Step 1: Write the failing test `tests/client-auth.test.ts`** with `startIssuer()` and a scripted `Browser` that fetches the authorize URL with `redirect: "manual"` and returns the `Location` as the callback URL (or `{ type: "cancel" }`). Cases:
  - `config`: only configured providers are returned in order; each missing or invalid variable throws `AuthConfigError`; mode absent returns `undefined`; callback equals `orderflow-it://auth/callback` for scheme `orderflow-it`.
  - `pkce`: verifier is 43 to 128 base64url characters and differs each call; the challenge for the RFC 7636 sample verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` is `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`.
  - `sign in succeeds for a provisioned user`: tokens come back, and the access token verifies with `createVerifier` from Task 3.
  - `cancellation`: browser `cancel` and issuer `behavior: "cancel"` both give `{ status: "cancelled" }` and call no token endpoint.
  - `closed sign-up`: an email that is not provisioned gives `{ status: "denied", reason: "signup_disabled" }` and `issuer.users.size` is unchanged.
  - `callback hardening`: a callback URL on another scheme, a callback with no `code`, and a callback whose `code` is replayed (second exchange) all fail without tokens.
  - `refresh`: `refreshTokens` returns new tokens and the old refresh token then throws `RefreshRejected`; a banned user throws `RefreshRejected`; a closed issuer throws a non-`RefreshRejected` error.
  - `broker`: with `accessTtlSeconds: 2` and an injected `now`, `bearer(handle)` returns the stored token while fresh, a different token after expiry, and **the handle itself never changes**. Ten concurrent `bearer` calls cause exactly one refresh request. After `RefreshRejected` the store is empty and `bearer` rejects with status 401. After an offline failure the store still holds the refresh token.
  - `handles`: `isHandle(federatedHandle())` is true; `isHandle` is false for a 43-character base64url IT token.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement.** Follow Supabase's documented PKCE shapes: authorize with `provider`, `redirect_to`, `code_challenge`, `code_challenge_method=s256`; exchange with `POST /token?grant_type=pkce` and header `apikey`; accept errors in the query or the fragment of the callback; hold the verifier in memory only. Persist tokens in the broker's store as one JSON string.
- [ ] **Step 4: Run the test, typecheck, lint.** Expect pass.

---

### Task 8: Client wiring, configuration and screens

**Files:**
- Create: `src/auth/native.ts`, `src/auth/session.ts`
- Modify: `package.json` and `package-lock.json` (add `expo-web-browser` via `npm.cmd exec -- expo install expo-web-browser`), `src/data/client.ts`, `src/data/device.ts`, `src/features/Auth.tsx`, `src/App.tsx`, `public/orderflow.model.json`, `app.config.mjs`, `tools/release-profile.mjs`, `.env.example`, `shared/contracts.ts` (reuse `identity` from Task 4)
- Test: `tests/release-config.test.ts` (extend)

**Interfaces:**
- Consumes: Task 7 modules; `identity` contract (Task 4).
- Produces:
  - `tools/release-profile.mjs`: `export function federatedAuth(env): undefined | { issuer: string; providers: string[] }`. It returns `undefined` unless `EXPO_PUBLIC_ORDERFLOW_AUTH_MODE === "federated"`. In that mode it throws unless the issuer is a canonical HTTPS origin plus path (rehearsal may use `https://127.0.0.1:<port>`), the publishable key is present and is not a secret or service-role key, and every listed provider is one of the four ids. `androidRelease`'s return shape is **unchanged** (the existing `deepEqual` test stays valid). `app.config.mjs` calls `federatedAuth(process.env)` and adds the `expo-web-browser` plugin.
  - `src/auth/native.ts`: Expo adapters for `PkceDeps` and `Browser` (`expo-crypto`, `expo-web-browser` `openAuthSessionAsync`) and a `TokenStore` over `expo-secure-store` under the key `orderflow-federated-v1` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
  - `src/auth/session.ts`: a module-level broker and `resolveBearer(token: string, force?: boolean): Promise<string>`, which returns IT tokens unchanged and resolves handles through the broker.
  - `Login` in `device.ts` gains `method: "password" | "federated"` (default `"password"` when absent in older stored values).
  - `request()` in `client.ts` resolves the bearer before starting the 4.9 s timer. After a 401 on a federated handle it forces one refresh and retries once. A second 401 propagates as today.

- [ ] **Step 1: Write the failing release-config test cases** in `tests/release-config.test.ts`: `federatedAuth({})` is `undefined`; a complete federated env returns `{ issuer, providers: ["google","azure"] }`; each of the issuer, key and providers removed throws; a key starting `sb_secret_` throws; a provider `"github"` throws; an `http://` issuer throws; and the existing store-profile assertions still pass untouched.
- [ ] **Step 2: Run it and see it fail**, then implement `federatedAuth` and the `app.config.mjs` change. Expect pass.
- [ ] **Step 3: Install the dependency.** `npm.cmd exec -- expo install expo-web-browser`. Confirm `package.json` pins the Expo 58 compatible version and the lockfile changed only for this package. Run `npm.cmd audit --omit=dev --audit-level=high` and record the result.
- [ ] **Step 4: Implement the client wiring.**
  - `Auth.tsx`: when `readPublicAuth` returns a config, show one button per configured provider (labels from the model file) and no password, invitation or enrollment controls. If `readPublicAuth` throws `AuthConfigError`, show the `authUnavailable` notice and no sign-in control, and never fall back to the password form. Pass `allowLoopback: __DEV__`. Success sequence: `broker.begin(handle, tokens)`, `GET /v1/sessions/current` with the handle, `storeLogin({ login: identity.loginId, token: handle, expiresAt: identity.expiresAt, method: "federated" })`, `onLogin`. On `IDENTITY_NOT_LINKED` or any failure after `begin`, call `broker.end` and `endIssuerSession` best-effort and show the mapped message. In unlock mode (`fixedLogin`), a returned `loginId` that differs from `fixedLogin` is refused with `ACCOUNT_MISMATCH` and the new session is ended. Cancellation shows no error. Denied sign-up shows the `signupClosed` message.
  - `App.tsx`: no behavior change except sign-out, which for a federated login also calls `broker.end` and `endIssuerSession`, then the existing `DELETE /v1/sessions/current`. `Session key={login.token}` keeps working because the handle is stable.
  - `public/orderflow.model.json`: add labels `signInWith`, `provider.google`, `provider.azure`, `provider.apple`, `provider.facebook`, `authUnavailable`, `signupClosed`, `accountMismatch` and the error codes `IDENTITY_NOT_LINKED`, `IDENTITY_UNAVAILABLE`, `ROUTE_UNAVAILABLE` if absent.
  - `.env.example`: add the server and public variables with placeholder values only.
- [ ] **Step 5: Gates.** `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check`, `npm.cmd test`, then `npm.cmd exec --no -- expo export --platform android --output-dir .local/fed/bundle-android` and record the bundle SHA-256. Expect all pass and a bundle produced.

---

### Task 9: Installed-client run and README capture

**Files:**
- Create: `tests/issuer-fixture-cli.ts` (a runnable wrapper, not matched by `tests/*.test.ts`)
- Create: `docs/evidence/orderflow-queue-dock4.png` (new lead capture)
- Modify: none in product source unless a defect is found. Any defect gets a failing test in the task that owns the code first.

This task is the installed-device evidence. It is allowed to end as "unrun" for the parts that cannot run here, and each part is reported on its own.

- [ ] **Step 1: Preconditions.** Probe ports 5761 to 5763 and the fixture port you choose. Confirm the emulator with `adb -s emulator-5596 emu avd name` equals `OrderFlow_IT_API35`. If it is not running or its identity differs, stop this task and record it as unrun.
- [ ] **Step 2: Seed a believable synthetic site in the IT database** through the owner connection and the real API. Business `Harbor Point DC`, site `Dock 4 · Evening shift`, lead login `evening-lead` with roles supervisor, picker, packer and handoff, and a second picker. Release five orders with references like `SO-48213`, with real SKUs and bins, and drive them through the API to the states Available (two), Claimed (one), Packed (one) and Handed over (one). Existing IT data is not deleted.
- [ ] **Step 3: Debug dev-client run against the HTTP fixture.** Start `tests/issuer-fixture-cli.ts` on a free loopback port (provision the lead's email, behavior `approve`), start the API in federated mode against it with `ORDERFLOW_ENV=it`, run `adb -s emulator-5596 reverse` for the API, Metro and fixture ports, and start Metro with the public auth variables. On the emulator verify: configured providers only; sign in for a linked person reaches the site list; cancel returns to sign-in without an error; an unprovisioned email ends at the sign-up-closed message with no row added to `issuer.users`, `person`, `identity_link` or `staff_session`; revoking the site with the operator command empties the open queue on the next refresh. Drive the UI with `uiautomator` and `adb input`, as earlier evidence did. Record each result as pass or fail.
- [ ] **Step 4: Release-profile attempt.** Check `.local/v7` for the rehearsal certificate, CA and `rebuild-release.ps1` tooling. If they can be reused read-only, build the `rehearsal` profile with the federated variables and an HTTPS issuer fixture signed by the same CA, install it with `adb -s emulator-5596 install`, and repeat the success and cancel checks. The system browser must trust the CA for this to work. If the browser leg cannot trust the fixture, or the toolchain is unavailable, record the release-profile run as **unrun** with the reason. Do not substitute the debug result for it.
- [ ] **Step 5: Capture the README lead image** from the seeded site's queue (filters visible, an Available row, the Claimed row and the Packed row), preferably from the release-profile install so the development client's Tools button is absent. If only the debug client ran, hide the Tools button through the development menu setting and say so in the alt text and evidence. Save as `docs/evidence/orderflow-queue-dock4.png` with `adb exec-out screencap -p`. Keep the old `orderflow-queue-states.png` as historical evidence.
- [ ] **Step 6: Inspect the image.** Read the PNG, confirm it shows no real data, no development-client chrome (or explains it), and stays legible at the README's displayed width (about 400 px). Record its SHA-256.
- [ ] **Step 7: Stop only what this task started.** Stop the fixture, API and Metro processes by the process IDs recorded when they were launched. Leave PostgreSQL and the emulator as found.

---

### Task 10: Documentation

**Files:**
- Create: `docs/FEDERATED-SIGN-IN.md`
- Modify: `docs/03-ARCHITECTURE.md`, `README.md`, `docs/openapi.yaml`, `docs/04-DATA-AND-API-CONTRACTS.md`, `docs/05-SECURITY-AND-PERMISSIONS.md`, `docs/07-MOBILE-BUILD-AND-RELEASE.md`, `docs/10-PROGRESS-AND-HANDOFF.md`, `docs/RELEASE-EVIDENCE.md`

- [ ] **Step 1: Architecture opening.** In `docs/03-ARCHITECTURE.md` replace section 1 ("Observed boundaries", the November 24 empty-repository inspection) with `## 1. The pick-to-handoff flow`: a table with one row per stage (release, claim, pick, shortage and resolve, pack, handoff, return inspection, recovery), naming the actor, the screen, the server transition, who owns the data, and the test that proves it, plus one short paragraph on what OrderFlow does not write (inventory, refunds). Update the contents line and every inbound link or fragment that pointed at `#1-observed-boundaries` (search the repository). Move the removed chronology and its table, unchanged, into `docs/RELEASE-EVIDENCE.md` as a dated entry titled `November 24, 2026 · Initial boundary inspection`.
- [ ] **Step 2: Architecture content.** Update section 7 (auth surfaces and the federated provider buttons), section 8 (`GET /v1/sessions/current`, mode exclusivity), section 10 (UC-1 and UC-2 notes plus new UC-21 federated sign-in and UC-22 operator enrolls and links, each with the test named from Tasks 4 to 6), section 12 (token lifetime versus the 12 hour and 30 minute session rules), section 13 (key-set verification and the issuer trust boundary) and the Supabase row of section 17 (implemented and verified locally, live provider verification pending).
- [ ] **Step 3: Operator guide `docs/FEDERATED-SIGN-IN.md`.** State who owns what (product owner: issuer project and provider registrations; operator: API host, database and linking; the app: public configuration only), then give the steps with exact commands and variables: create a dedicated issuer project per environment with sign-ups disabled and asymmetric signing keys; register each provider; allow-list the exact callback per environment (`orderflow-it://auth/callback`, `orderflow-dev://auth/callback`, `<package id>://auth/callback`); API environment (`ORDERFLOW_AUTH_MODE`, `ORDERFLOW_AUTH_ISSUER`, `ORDERFLOW_AUTH_AUDIENCE`, `ORDERFLOW_AUTH_JWKS_URL`); start, then `curl /readyz` expecting schema 5; operator commands in order (`enroll-staff`, `provision-issuer`, `link-identity`, `revoke`, `unlink-identity`); the app's public variables; failure behavior for each case (unknown person, cancelled sign-in, expired refresh token, key-set outage, revoked site, closed sign-up); and what was confirmed locally with the exact test names. End with a per-provider live-check checklist (pre-enrolled person succeeds, unknown person gets no issuer account and no grant) marked **pending owner verification**, and the caveat that a provider returning no verified email cannot attach to a preprovisioned issuer account.
- [ ] **Step 4: README.** Replace the lead image with `docs/evidence/orderflow-queue-dock4.png` and a caption that matches what it shows. Update the status table row for provider sign-in to local-verified and live-pending, add the new configuration names and a short "Sign in with a work account" subsection that links to the operator guide, and update the first-task steps and the sessions bullet. Keep every existing packed, claimed and recovery capture.
- [ ] **Step 5: Other docs.** `openapi.yaml` (the new route, bearer description, `IDENTITY_NOT_LINKED` and `IDENTITY_UNAVAILABLE`, mode note), `04` (`identity_link`, schema 5, nullable `password_hash`, rollback boundary), `05` (issuer verification, closed sign-up, secret custody), `07` (public auth variables and the build-time checks), `10-PROGRESS-AND-HANDOFF.md` (current state).
- [ ] **Step 6: Release evidence entry.** Add `## December 6, 2026 · Federated staff sign-in` at the top of `docs/RELEASE-EVIDENCE.md`: source revision and branch, environment (Node 24.15.0, PostgreSQL 18.7, emulator identity), dataset, exact commands, and one row per gate with the observed result. Keep four classes separate: local tests, installed-device runs, hosted environments (unrun) and Play-track (unrun). Update the "Provider sign-in" row and the Supabase row under open owner actions. Record the new screenshot's SHA-256.
- [ ] **Step 7: Verify the Markdown.** Write a checker outside the repository at `C:\Users\chand\AppData\Local\Temp\claude\s\660462250421\scratchpad\check-docs.mjs` that takes the repository root as an argument and, for every changed `.md` file, resolves each relative link, each `#fragment` against the GitHub heading slug of the target, and each image path, and reports the PNG dimensions. Run it with Node 24 from outside the repository. Expect zero failures, and fix any it reports. Then read each changed Markdown file once and view each changed image at README display size.

---

### Task 11: Final gates and handback

**Files:** none new.

- [ ] **Step 1: Full gates.** `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check`, `git diff --check`, `npm.cmd test`, `npm.cmd run coverage`. Expect all pass, no skipped tests and every coverage metric at or above 90%. Record the counts and percentages.
- [ ] **Step 2: Focused checks by name.** Run `tests/auth-config.test.ts`, `tests/identity-migration.test.ts`, `tests/issuer-verify.test.ts`, `tests/federated-session.test.ts`, `tests/federated-operator.test.ts`, `tests/federated-recovery.test.ts` and `tests/client-auth.test.ts` individually and record each result. Run the smallest failing input for each Review Focus item against the pre-change code path if it can be shown (for example, a minted JWT against the unchanged `it` mode returns 401, and the same JWT in federated mode now returns 200 for a linked subject).
- [ ] **Step 3: Rebuild check.** Confirm `readyz` reports ok at schema 5 on the IT database and that the test database holds schema 5.
- [ ] **Step 4: Working tree.** `git status --short` lists only intended paths. No secret or `.local` file is tracked. Run a secret scan over the diff for `sb_secret_`, `service_role`, `BEGIN PRIVATE KEY` and connection strings with passwords.
- [ ] **Step 5: Handback message.** Report changed paths, the commands that were run with their actual results, the smallest failing input that now passes, and the open gates: the product owner's issuer project and provider registrations and the live per-provider checks; the release-profile device run if it was unrun; Neon qualification; producer integrations. State that nothing was committed, pushed or published and that spend was $0.
