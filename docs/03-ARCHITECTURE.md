# OrderFlow architecture

[1. Observed boundaries](#1-observed-boundaries) · [2. Proposed design](#2-proposed-design) · [3. Proposed source ownership](#3-proposed-source-ownership) · [4. Runtime and risk](#4-runtime-and-risk) · [5. Return paging and current grants](#5-return-paging-and-current-grants) · [6. Android release and HTTPS service](#6-android-release-and-https-service) · [7. Screens, dialogs and entry points](#7-screens-dialogs-and-entry-points) · [8. API routes](#8-api-routes) · [9. Work state machine and roles](#9-work-state-machine-and-roles) · [10. Use cases](#10-use-cases) · [11. Sequences](#11-sequences) · [12. Keys, units, revisions and lifetimes](#12-keys-units-revisions-and-lifetimes) · [13. Storage and trust boundaries](#13-storage-and-trust-boundaries) · [14. Independent observation](#14-independent-observation) · [15. Guided code walkthrough](#15-guided-code-walkthrough) · [16. Extension exercise](#16-extension-exercise) · [17. Cross-system prerequisites](#17-cross-system-prerequisites)

## 1. Observed boundaries

Read-only inspection on November 24, 2026. The original Git repositories and IT copies represent different evidence. The OrderFlow target was empty and had no Git ancestry or configured remote. Relative source links resolve from the Retail Apps workspace.

| Entity / owner                                            | Source and observed status                                                                                                                                                                                                                                                                                                                                                 | Prerequisite to connect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fulfillment work, legacy FulfillOps                       | Original `4d9f27b`, local main shown behind the tracked origin by two commits. Original and IT `FulfillmentModule` both inject `InMemoryOrderRepository`; `FulfillmentService` uses a process-local idempotency map. `FulfillmentController` exposes demo order/action routes and the inspection found no durable employee/site-scoped claim contract in either copy.      | Approve a durable fulfillment owner and scope real staff access. Resolve cutover under [ADR 001](adr/001-fulfillment-authority.md). [Original module](../../../FulfillOps/fulfillops-backend/src/fulfillment/fulfillment.module.ts) · [IT module](../../../.runtime/it/apps/FulfillOps/fulfillops-backend/src/fulfillment/fulfillment.module.ts) · [Rebuild evidence](../../../docs/handoffs/APP-06_FULFILLOPS_REBUILD.md)                                                                                             |
| Sales lines and financial order status, CommerceHub       | Original branch `feature/be02-order-events` at `7d65634` with local tracked and untracked work. `CommerceService.createOrderTransaction` decrements catalog stock before writing the order. The current event work validates `ORDER_PLACED`. The IT copy has distinct V4 verified customer ownership and V6 verified application sessions, which establish customer scope. | An authorized, site-scoped release event with business/source/line IDs, eligible quantities and revision is needed. Confirm whether the checkout inventory decrement remains the inventory posting under the chosen cutover. [Order transaction](../../../CommerceHub/commercehub-backend/src/main/java/com/commercehub/order/CommerceService.java) · [Event type](../../../CommerceHub/commercehub-backend/src/main/java/com/commercehub/events/OrderEvent.java) · [IT instructions](../../../docs/IT_ENVIRONMENT.md) |
| Availability, reservations and stock effects, StockSync   | Original `feature/stk-01-stable-receipt-key` at `96fbeb0` with local changes. Both inspected controllers expose reservation creation and release. There is no confirmed OrderFlow-specific consume or return disposition receipt for the proposed owner mapping.                                                                                                           | Approve inventory scope, stable shipment and return effect keys, consume and restock contracts, and reconciliation against the actual engine. [Original controller](../../../StockSync/stocksync-backend/src/inventory/inventory.controller.ts) · [IT controller](../../../.runtime/it/apps/StockSync/stocksync-backend/src/inventory/inventory.controller.ts)                                                                                                                                                         |
| Payment and refund, originating sales channel / PayBridge | Original `feature/pb-01-payment-intent-keys` at `040c5dc`. The controller has refund actions under the payment simulator domain. A return inspection supplies no finance authorization.                                                                                                                                                                                    | An authorized read-only refund-status projection with a verified source mapping. [Payment controller](../../../PayBridge/paybridge-backend/src/main/java/com/paybridge/api/PaymentController.java) · [Rebuild evidence](../../../docs/handoffs/APP-05_PAYBRIDGE_REBUILD.md)                                                                                                                                                                                                                                            |
| Physical handoff and return inspection                    | Proposed OrderFlow manual-mode data belongs to the dedicated fulfillment module. Carrier and external stock and payment confirmations remain unavailable.                                                                                                                                                                                                                  | Verify the operator/site grant and observe the actual physical event before recording handoff.                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 2. Proposed design

```mermaid
flowchart LR
  Staff["Site staff and scoped support viewer"] --> App["OrderFlow native app"]
  App -->|"Authenticated REST"| API["Local OrderFlow service"]
  App -->|"Scope-bound drafts and pending operations"| SQLite[("Mobile SQLite")]
  API --> PG[("Dedicated PostgreSQL")]
  Sales["CommerceHub release authority"] -.->|"Future approved event"| API
  API -.->|"Future approved inventory effects"| Stock["StockSync"]
  Finance["Originating sales channel"] -.->|"Future status projection"| API
```

```mermaid
flowchart TD
  Nav["Native stack and session gate"] --> Features["Queue, pick, pack, handoff, returns"]
  Features --> Data["Validated API client and query cache"]
  Features --> Device["Scanner, secure session and draft adapters"]
  Data --> Transport["API transport and scoped authorization"]
  Transport --> Work["Fulfillment commands and queries"]
  Transport --> Identity["Enrollment, sessions and membership"]
  Work --> Store["PostgreSQL repository and transaction boundary"]
  Identity --> Store
```

```mermaid
sequenceDiagram
  participant A as Picker A
  participant B as Picker B
  participant S as OrderFlow API
  participant D as PostgreSQL
  A->>S: Claim work at revision 1
  B->>S: Claim same work at revision 1
  S->>D: Authorize and serialize both on work row
  D-->>S: One claim plus audit and receipt committed
  S-->>A: Claim receipt at revision 2
  S-->>B: Conflict with scoped current state
  A->>S: Reauthenticate and read after restart
  S->>D: Read scoped work and history
  D-->>A: Same persisted claim via API
```

The phone renders native views through Fabric. TurboModules expose typed native capabilities. JSI bridges JavaScript and native execution and synchronous tasks can still block the UI. Hermes runs the bundled JavaScript. Metro supports development and packages the release bundle. Use Expo local development builds with React Navigation native stack, one TanStack Query cache, cancellable reads and scoped query keys. Drafts use SQLite and current input or focus stays local to the screen. Keep a screen-level error boundary and a repository command layer for asynchronous failures. [React Native architecture](https://reactnative.dev/architecture/landing-page) · [Expo local builds](https://docs.expo.dev/guides/local-app-development/)

## 3. Proposed source ownership

| Path                                         | Responsibilities and dependency boundary                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `src/features/`, `src/navigation/`           | Typed route params, screens, UI state and workflow hooks. Depend on domain contracts and adapters.                                       |
| `src/platform/`, `src/data/`                 | Scan input, secure secrets, SQLite and lifecycle adapters. Validate network data and scope every cache lookup.                           |
| `public/orderflow.model.json`, `src/shared/` | Localized authored UI text, tokens and typed content adapter. Business records stay in API responses and user input.                     |
| `server/identity/`                           | Enrollment, session and membership. Provides a bound actor and access decision. Owns identity tables.                                    |
| `server/fulfillment/`                        | Owns warehouse work, release intake, status, pick quantities, packages, handoff, returns and audit. Imports identity's public interface. |
| `server/db/`, `migrations/`                  | PostgreSQL transaction helpers and versioned migrations. Use separate migration and runtime roles.                                       |
| `tests/`, `tools/`                           | Domain/native component checks, real-engine integration, tooling and artifact verification.                                              |

One local service and one dedicated database. A future effects worker can use the same application and durable journal after approval. Service decomposition needs evidence of an independent owner or capacity boundary.

## 4. Runtime and risk

| Risk                                     | Control and evidence required                                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate inventory ownership            | Only manual releases in the new namespace. Future connected work holds until the inventory owner confirms the reservation policy and cutover proves one posting.                                                                      |
| Device lock, revocation or lost response | Store credentials using native secure storage. Verify staff and site scope, receipt reconciliation and SQLite lifecycle before release. Defer persistent real-data drafts until encrypted storage and backup exclusions are verified. |
| Unconfirmed PostgreSQL capacity          | Dedicated local cluster and explicit ownership. Measure query load and disk, alert locally, verify restore before use with important records.                                                                                         |
| Camera, wedge and iOS compatibility      | Use the device matrix. Camera denial always leaves manual input. Vendor scanner integration requires identified hardware and permission.                                                                                              |
| Build and field limitations              | Use pinned compatible tools and test a packaged APK off Metro. Require an approved HTTPS endpoint and eligible hardware for connected field checks.                                                                                   |

## 5. Return paging and current grants

| Capability | Contract and ownership |
| --- | --- |
| Returns | The detail route continues to embed the first 100 UUID-ordered returns for installed clients. The native detail and each action picker use explicit pages from `GET work/{id}/returns`. The picker requests `requested`, `received` or `inspected` for the corresponding action and shows the UUID, status, SKU and quantity. An exclusive UUID cursor keeps later pages stable when sort values such as SKU and quantity are identical. Each page reads live status. New or newly eligible rows below the cursor appear when the worker returns to the first page. Other eligible rows can appear on later pages. |
| Activity | The detail route continues to embed the latest 50 events. `GET work/{id}/history` walks backward with an exclusive revision cursor. Newer revisions are visible from the first page and do not shift an older continuation. Both paths omit the actor reference for support-only readers. A support-only reader has no return-page access or action picker. |
| Command authorization | The API binds the actor from the session. The same PostgreSQL transaction locks the current membership and site, checks the person and locks the active session against deletion, then checks permission. It serializes matching operations and locks the work aggregate before checking the current claim and role-specific visibility. A grant change that acquires its row lock first applies to the command. A command that locks the grant first can commit before the change. Receipt reconciliation checks the same boundary and eligibility, and ordinary receipt reads use a consistent current-grant snapshot. See [PostgreSQL row-level lock compatibility](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS). |
| Queue | The first page records bounded work IDs in priority, due date and UUID order. Continuations recheck site, session, roles, work eligibility and filters, then reproject from PostgreSQL in that original order. A page can be empty and still carry a cursor. A role change invalidates its continuation. New work appears after refresh. |
| Native cache | Each session owns its query cache. Site and role set scope read keys. A role change remounts affected screens and evicts obsolete projections. A missing item or action stays local to that screen. Uncertain authorization triggers a grant read. An explicit site denial hides the site. A transient failure can retain previously authorized data with its timestamp. Foreground grant checks refresh the role set every 10 seconds. |
| Migration and cost | Schema 4 adds the return paging index and a search-path-pinned grant-lock function with app-role-only execution. It rewrites no records. Re-run the checksummed migrator to verify the current schema, deploy the API before the newer mobile client, and keep the schema 4 API available for both client versions. The previous server expects schema 3. Recovery after migration should use a forward-compatible hotfix or an authorized, separately rehearsed database-and-service restore. Shortage reason codes (section 10, UC-10) add no migration: the code travels in the existing `work_event.details` JSON, so the schema stays at 4. Local verification used loopback only and cost $0. Hosted query performance and contention remain release checks. |

## 6. Android release and HTTPS service

The existing IT adapter remains on loopback. `server/hosted.ts` exposes the same dispatcher through TLS with an exact Host check, no browser origins, response caching disabled and redacted request logs. `server/hosted-db.ts` uses one direct `pg` connection per transaction, certificate verification and a dedicated runtime role. The migration and operator entry points use the separate owner role. Schema 4 remains additive.

OrderFlow's queue snapshots and rate limits are process-local. A single Node process is the deployment candidate. A restart clears the cursors and admission windows. Durable records and receipts stay in PostgreSQL. Confirm the host's network and admission controls before using real staff data. [Runtime manifest and rollout](INFRASTRUCTURE-AND-COST.md#hosted-pilot-candidate)

The Android store and rehearsal profiles inject a canonical HTTPS origin, package and version through Expo prebuild, then load signing inputs from the build environment. The package ID matches the deep-link scheme. The rehearsal certificate applies only to the loopback profile. Both retain the existing Android backup, transfer and cleartext restrictions. [Build and store claims](07-MOBILE-BUILD-AND-RELEASE.md#android-store-and-rehearsal-profiles)

## 7. Screens, dialogs and entry points

Everything below is read from [src/App.tsx](../src/App.tsx), [src/features/](../src/features/) and [src/data/](../src/data/). There are no tabs. Navigation is one native stack, `RouteMap` in [types.ts](../src/features/types.ts).

| Surface | Source | Reached from | Notes |
| --- | --- | --- | --- |
| **Auth** (sign-in) | [Auth.tsx](../src/features/Auth.tsx) | App start with no stored session | Staff ID and password to `POST /v1/sessions`. |
| **Auth** (redeem invitation) | [Auth.tsx](../src/features/Auth.tsx) | Button on sign-in | Invitation code and new password (12+ characters) to `POST /v1/invitation-redemptions`. Returns to sign-in on success. |
| **Auth** (unlock) | [Auth.tsx](../src/features/Auth.tsx) `fixedLogin` | Any 401 while signed in, or a stored but expired session | Staff ID is fixed. Offers sign-in again or sign-out. The old session's query cache is dropped. |
| **Sites** | [App.tsx](../src/App.tsx) `siteScreen` | After sign-in | One card per grant with the site's time zone. Empty: "You have no active site grants." |
| **Queue** | [Queue.tsx](../src/features/Queue.tsx) | Sites | Filters `all`, `available`, `mine`, `exception` (labelled Shortage), `packed`, `handed_over`. Exact order-reference search. Cursor paging ("Load more"). Refetches every 10 s while focused. |
| **Report** (inline card) | [Report.tsx](../src/features/Report.tsx) | Queue, **only if the site grant includes `supervisor`** | Toggled in place. |
| **Release** | [Release.tsx](../src/features/Release.tsx) | Queue **New release**, `supervisor` only | Fields, add/remove lines, review, commit. A pending release is recovered with its original key before a new one. |
| **Recovery** | [Recovery.tsx](../src/features/Recovery.tsx) | Queue **Recover pending work** | Lists this account's and site's pending operations with **Recover operation**. |
| **Detail** | [Detail.tsx](../src/features/Detail.tsx) | Queue row, or deep link | Action buttons come from the server's `allowedActions`. Form, lines, returns page list, activity page list. |
| **Action form** | [ActionForm.tsx](../src/features/ActionForm.tsx) | Detail action button | One form per action. Choice buttons come from `choiceFields`. |
| **Scanner** | [Scanner.tsx](../src/features/Scanner.tsx) | Pick form **Scan barcode** | Camera denial leaves manual entry. Only mounted while the screen is focused. |
| **Error boundary** | [App.tsx](../src/App.tsx) `ScreenBoundary` | Any render failure | "Unavailable" with Retry. Keyed by role set so a role change remounts the screen. |

**Dialogs** (all native `Alert`): confirm handoff (`confirmHandoff`), confirm cancel (`confirmCancel`), confirm a reduced quantity when resolving a shortage (`confirmPartial`), and discard saved drafts on sign-out (`discardDrafts`). Dismissing any of them changes nothing and sends nothing.

**Alternate entry points.**

| Entry | Behavior |
| --- | --- |
| Deep link `orderflow-dev://sites/<site>/work/<work>` or `orderflow-it://...` | Opens Detail. Both IDs must be UUIDs. A release build uses its own package ID scheme. Anything else is ignored. See `allowedLink` in [App.tsx](../src/App.tsx). |
| Cold start with a stored session | Goes to Sites, then the grant check runs. An expired session shows the unlock screen. |
| Pending key found on a Detail or Release screen | The action buttons are replaced by the pending card. A second command on the same task is blocked until it is recovered. |
| Foreground resume | React Query refetches grants and visible queries; grants also refetch every 10 s. |
| Camera permission denied | Manual SKU entry stays available. |

**Role-only actions.** The server decides in [allowedActions](../server/work/records.ts#L64); the client only draws what it receives.

| Role at the site | Actions offered (when the work's state allows them) |
| --- | --- |
| `picker` | `claim`; as holder: `pick`, `shortage`, `release_claim` (claimed state only) |
| `packer` | `pack` |
| `handoff` | `handoff`, `receive`, `inspect`, `open_return` |
| `supervisor` | `reassign`, `resolve`, `cancel`, `disposition`, `open_return`; also **New release** and **Operations report** |
| `support` | No actions. Activity without actor references. No lines and no return pages. |
| `owner` | Granted only by operator bootstrap. It carries none of the above by itself. |

## 8. API routes

Dispatcher: [api.ts](../server/api.ts#L19). Work routes: [routes.ts](../server/work/routes.ts#L32). All site routes are `/v1/sites/{siteId}/...`. Mutations require an `Idempotency-Key` UUID.

| Method and path | Roles | Purpose |
| --- | --- | --- |
| `GET /healthz`, `GET /readyz` | none | Liveness. Readiness is 200 only when the migration table reports the exact schema version. |
| `POST /v1/sessions`, `DELETE /v1/sessions/current` | none, session | Sign in (12 h, 30 min idle), sign out. |
| `POST /v1/invitation-redemptions` | none | Single-use invitation to person and membership. |
| `GET /v1/sites` | session | The caller's current, unrevoked grants. |
| `GET .../work`, `.../work/{id}`, `.../work/{id}/returns`, `.../work/{id}/history` | by visibility | Queue, detail, return pages, activity pages. |
| `GET .../report` | `supervisor` | Seven-day figures in the site's time zone. |
| `GET .../operations/{key}` | the original actor, command role still held | Read a receipt (7-day window). |
| `POST .../operations/{key}/reconciliation` | same role as the original command | Return the committed receipt, or close the key. |
| `POST .../releases` | `supervisor` | Create work. |
| `POST .../work/{id}/claim`, `claim/release`, `claim/reassign` | `picker`, `picker` (holder), `supervisor` | Claim lifecycle. |
| `POST .../work/{id}/lines/{lineId}/picks`, `.../shortages` | `picker` (holder) | Pick and shortage. |
| `POST .../work/{id}/shortages/{id}/resolve` | `supervisor` | Wait or approve reduced quantity. |
| `POST .../work/{id}/packages`, `.../handoffs`, `.../cancel` | `packer`, `handoff`, `supervisor` | Pack, handoff, cancel. |
| `POST .../work/{id}/returns`, `.../returns/{id}/receive`, `.../inspections`, `.../disposition` | `handoff` or `supervisor`, `handoff`, `handoff`, `supervisor` | Return workflow. |

The full contract is [openapi.yaml](openapi.yaml).

## 9. Work state machine and roles

```mermaid
stateDiagram-v2
  [*] --> released: release.create (supervisor)
  released --> claimed: work.claim (picker)
  claimed --> released: claim.release (holder)
  claimed --> picking: line.pick, units left
  claimed --> picked: line.pick, all lines complete
  claimed --> exception: line.shortage
  picking --> picking: line.pick, units left
  picking --> picked: line.pick, all lines complete
  picking --> exception: line.shortage
  exception --> picking: shortage.resolve, wait or partial with units left
  exception --> picked: shortage.resolve, all lines now complete
  picked --> packed: work.pack (packer)
  packed --> handed_over: work.handoff (handoff, observed)
  handed_over --> handed_over: return.open, receive, inspect, disposition
  released --> cancelled: work.cancel (supervisor)
  claimed --> cancelled: work.cancel
  picking --> cancelled: work.cancel
  exception --> cancelled: work.cancel
  picked --> cancelled: work.cancel
  packed --> cancelled: work.cancel
```

| Command (`work_event.type`) | From | Guards and failures | Source |
| --- | --- | --- | --- |
| `release.create` | none | Unique source release and order per business (`RELEASE_CONFLICT`). `observedAt` not more than 5 minutes ahead. | [commands.ts](../server/work/commands.ts#L166) |
| `work.claim` | `released`, no active claim | `ALREADY_CLAIMED` (the loser of a race sees no current work) | [transitions.ts](../server/work/transitions.ts#L13) |
| `claim.release` | `claimed` | Holder only (`CLAIM_NOT_OWNED`). Not possible after the first pick. | [transitions.ts](../server/work/transitions.ts#L22) |
| `claim.reassign` | `claimed`, `picking`, `exception` | Target must hold `picker` at the site (`ASSIGNEE_UNAVAILABLE`). Old claim is ended, new one inserted. | [transitions.ts](../server/work/transitions.ts#L29) |
| `line.pick` | `claimed`, `picking` | Holder only. `WRONG_PRODUCT` unless SKU or a barcode alias matches exactly. `QUANTITY_EXCEEDS_REMAINING`. | [transitions.ts](../server/work/transitions.ts#L65) |
| `line.shortage` | `claimed`, `picking` | Holder only. Units not above what remains. Code from `shortageReason`, default `other`. | [transitions.ts](../server/work/transitions.ts#L79) |
| `shortage.resolve` | `exception` | `wait` or `partial`. `partial` lowers approved units and cannot leave an empty package (`EMPTY_PACKAGE`). | [transitions.ts](../server/work/transitions.ts#L102) |
| `work.pack` | `picked` | Contents must match every approved line exactly (`PACK_CONTENTS_MISMATCH`). | [transitions.ts](../server/work/transitions.ts#L132) |
| `work.handoff` | `packed` | `observed: true`, observation time between release and now + 5 min, package must belong to the work. | [transitions.ts](../server/work/transitions.ts#L154) |
| `work.cancel` | any but `handed_over`, `cancelled` | Needs a physical disposition once units were picked. Ends every active claim. | [transitions.ts](../server/work/transitions.ts#L171) |
| `return.open` | `handed_over` | Units plus existing requests cannot exceed what was delivered (`RETURN_CAPACITY_EXCEEDED`). | [returns.ts](../server/work/returns.ts#L10) |
| `return.receive`, `.inspect`, `.disposition` | `handed_over` | One step each, in order (`RETURN_TRANSITION_DENIED`). `restock_eligible` needs condition `intact`. | [returns.ts](../server/work/returns.ts#L48) |

Every transition happens inside one PostgreSQL transaction that also writes the `work_event` row (unique on work and revision) and the `operation_receipt`, so the revision, the audit event and the receipt cannot disagree.

**No transition writes inventory or money.** The only tables OrderFlow writes are its own work, line, claim, event, receipt, closure, shortage, package, handoff and return rows ([migrations/](../migrations/)). There is no stock table and no payment table to write.

## 10. Use cases

Each row names the actor, what must already be true, the screen chain, what is read or changed, who owns that data, the result, and the test that proves it. "E2E" means a real PostgreSQL engine behind the real HTTP handler. "Emulator" means seen on the task-owned Android emulator; those runs are recorded in [RELEASE-EVIDENCE.md](RELEASE-EVIDENCE.md) and have no automated test. Paths are in `tests/`.

| ID | Use case | Actor and prerequisites | Screen chain | Data read or changed (owner) | Result and edge outcomes | Test |
| --- | --- | --- | --- | --- | --- | --- |
| UC-1 | Enroll | New staff with an unused, unexpired invitation from the operator | Auth, **Redeem invitation**, Auth | `invitation.used_at`, `person`, `membership` (OrderFlow identity) | Account exists. Reuse or an expired code gives `INVITATION_UNAVAILABLE` (409). Password under 12 characters is refused client-side. | `fulfillment.test.ts` (E2E) |
| UC-2 | Sign in, unlock, sign out | Enrolled, not revoked | Auth, Sites; 401 shows Auth (unlock); **Sign out** | `staff_session` (OrderFlow identity). Phone secure store. | 12 h / 30 min idle sessions. Drafts need a confirmation to discard. Pending operations survive sign-out, sealed to account and site. | `fulfillment.test.ts`, `device-recovery.test.ts`, `recovery-boundaries.test.ts` |
| UC-3 | Choose site | Signed in | Sites, Queue | `GET /v1/sites` | Roles drive buttons. No grants shows "no active site grants". A revoked site shows the scoped error and hides data. | `site-navigation.test.ts`, `fulfillment.test.ts` |
| UC-4 | Browse and filter queue | Any role with visible work | Queue (filters, search, Load more) | `work` projection (OrderFlow work) | Role filters what exists: a picker sees released and own work, a packer sees picked onward. Empty shows "No work matches this view". A role change invalidates continuations (`GRANT_CHANGED`). Capacity: 1,000 ids per snapshot, then "narrow the filters". | `fulfillment.test.ts` (paging, snapshots, capacity) |
| UC-5 | Release work by hand | `supervisor` | Queue, Release, review, commit | `work`, `work_line`, event, receipt | Work appears at revision 1. A duplicate release or order reference is `RELEASE_CONFLICT`. Same key and body replays the original receipt. | `fulfillment.test.ts` |
| UC-6 | Claim | `picker`; work `released` | Queue, Detail, **Claim work**, Confirm | `claim`, event | Exactly one of two simultaneous claims wins. The loser gets `ALREADY_CLAIMED` and no work contents. Retry with the same key returns the winner's receipt. | `fulfillment.test.ts` (two real connections) |
| UC-7 | Release a claim | Holder, work `claimed` | Detail, **Release claim** | `claim.ended_at` | Work returns to `released`. Another picker is refused (`CLAIM_NOT_OWNED`). Not offered once a pick exists. | `fulfillment.test.ts` |
| UC-8 | Reassign | `supervisor`; claim active; target has `picker` | Detail, **Reassign picker** | `claim` old ended, new inserted | The old holder loses sight of the work. Their older receipt is sealed (see UC-17). | `fulfillment.test.ts`, `recovery-boundaries.test.ts` |
| UC-9 | Pick, scan or manual | Holder | Detail, **Confirm pick**, Scanner optional, **Save/Restore draft** | `work_line.picked_units`, event | `00042` matches only `00042`. Wrong product, over-quantity and wrong line are refused with no change. Last unit moves the work to `picked`. A draft is local only. | `fulfillment.test.ts`; scan on emulator |
| UC-10 | Report a shortage with a coded reason | Holder | Detail, **Report shortage**, choose reason, Confirm | `shortage`, event `details.reasonCode` | Work becomes `exception`. Unknown code is `INVALID_INPUT`. A client without a code is recorded as `other`. The code shows in Activity for full readers only, and in the report by reason. | `exception-reasons.test.ts`; emulator |
| UC-11 | Resolve a shortage | `supervisor`; work `exception` | Detail, **Resolve shortage**, Alert if partial | `shortage.resolved_at`, `work_line.approved_units` | `wait` keeps quantities. `partial` lowers approved units. Dismissing the alert sends nothing. | `fulfillment.test.ts` |
| UC-12 | Pack | `packer`; work `picked` | Detail, **Seal package**, Confirm | `package` | Mismatched contents are refused (`PACK_CONTENTS_MISMATCH`). | `fulfillment.test.ts` |
| UC-13 | Hand off | `handoff`; work `packed`; person observed it | Detail, **Confirm handoff**, Alert, Confirm | `handoff`, event | Cannot be confirmed without ticking the observed box. Racing cancel and handoff: exactly one wins. | `fulfillment.test.ts` (cancel/handoff race); emulator |
| UC-14 | Cancel work | `supervisor` | Detail, **Cancel work**, Alert | claims ended, event | Picked units need a physical-disposition note. Not allowed after handoff. | `fulfillment.test.ts` |
| UC-15 | Return: open, receive, inspect, disposition | `handoff` or `supervisor`; work `handed_over` | Detail, return action, pick a return from the paged list | `return_line` | Pages are stable under new rows. Duplicate opens are refused at capacity. Restock review needs an intact inspection. A support reader gets no return pages. | `return-pages.test.ts`, `fulfillment.test.ts`; emulator |
| UC-16 | Read the report | `supervisor` | Queue, **Operations report** | derived counts from events and returns | Figures cover seven days in the site's zone. Shortages split by reason. A failed refresh keeps dated figures. A non-supervisor gets 403. | `exception-reasons.test.ts`, `fulfillment.test.ts`; emulator |
| UC-17 | Resolve a pending action | The original actor; pending key on the phone | Detail pending card or Queue, Recovery, **Recover operation** | `operation_receipt`, `operation_closure` | Committed: original receipt, nothing re-sent. Not arrived: delivered once. Window ended: committed record or closure, never a late write. A second authorized worker cannot read or replay it. | `device-recovery.test.ts`, `fulfillment.test.ts`, `recovery-boundaries.test.ts`; emulator |
| UC-18 | Lose and regain access | Any | Any screen | grants (OrderFlow identity) | 401 shows the unlock screen. A removed site clears that site's views. A role change remounts screens and drops cached projections. A different account sees nothing from the previous one. | `site-navigation.test.ts`, `recovery-boundaries.test.ts` (revocation between return pages and during recovery), `fulfillment.test.ts` |
| UC-19 | Open a work item by link | Signed in with the grant | Link, Detail | work | A site or work the person cannot see shows the scoped error, no existence details. | `site-navigation.test.ts` (error mapping); link itself not automated |
| UC-20 | Read another site's work | A grant at site B only | Queue at B | none | Every read and write at site A is 404 `SCOPE_UNAVAILABLE`. Site B shows only its own empty queue. | `recovery-boundaries.test.ts` |

**Empty, denied, disconnected, interrupted, retry, restart.** Empty states are explicit (queue, returns, activity, pending). Denied responses are mapped in [access.ts](../src/data/access.ts): 401 is a session, 404 `SCOPE_UNAVAILABLE` a site, 403 `FORBIDDEN` or `GRANT_CHANGED` a grant, 404 `WORK_UNAVAILABLE` a work item, and `CLAIM_NOT_OWNED` or a missing line, shortage or package is a local action failure that keeps the site navigable. Disconnected reads keep dated data. A disconnected write stays pending. Retries reuse the key. A restart reloads the key from SQLite.

## 11. Sequences

### Write path: claim or pick

```mermaid
sequenceDiagram
  participant W as Worker
  participant A as App (Detail, device.ts)
  participant L as Phone SQLite
  participant S as API (http.ts, routes.ts)
  participant D as PostgreSQL
  W->>A: Confirm
  A->>L: INSERT pending key, tail, payload (one per task)
  A->>S: POST command, Idempotency-Key, expectedVersion
  S->>D: BEGIN, lock grant row, check role
  S->>D: advisory lock on site, actor, key
  S->>D: lock work row, re-read claim
  alt key already committed
    D-->>S: stored receipt
    S-->>A: original receipt
  else revision or claim differs
    S->>D: ROLLBACK
    S-->>A: 409 with current work if visible
  else transition allowed
    S->>D: apply transition, insert event and receipt, bump revision
    S->>D: COMMIT
    S-->>A: receipt
  end
  A->>L: on a receipt, delete pending key (and pick draft)
  A->>S: GET detail
```

### Recovery and read path

```mermaid
sequenceDiagram
  participant A as App
  participant L as Phone SQLite
  participant S as API
  participant D as PostgreSQL
  A->>L: read pending key for this account and site
  A->>S: GET operations/{key}
  alt receipt in 7-day window
    S-->>A: original receipt
  else RECEIPT_UNAVAILABLE and phone window (24 h) open
    A->>S: re-send same key and body
    S->>D: replay or first commit
    S-->>A: receipt
  else window over
    A->>S: POST operations/{key}/reconciliation
    S->>D: lock site, actor, key; look for committed evidence
    alt found
      S-->>A: committed receipt
    else absent
      S->>D: INSERT operation_closure
      S-->>A: closed_uncommitted
    end
  end
  A->>L: delete the matching pending row
  S-->>A: any 401 or scope 404 clears that site's views, keeps the row
```

### Shortage reason, from tap to report

```mermaid
sequenceDiagram
  participant A as ActionForm
  participant S as transitions.reportShortage
  participant D as work_event.details
  participant H as history and report reads
  A->>S: units, reason text, reasonCode (optional)
  S->>S: validate enum, default other
  S->>D: details.reasonCode stored with the event
  H->>D: history shows it to full readers; report sums units by code
```

## 12. Keys, units, revisions and lifetimes

| Concept | Rule | Where |
| --- | --- | --- |
| Operation key | A UUID made on the phone before sending. Unique per site, actor and key. The request body is fingerprinted: same key with different content is `IDEMPOTENCY_MISMATCH`. | [commands.ts](../server/work/commands.ts#L31) |
| Revision | `work.revision` counts committed changes. Each command carries `expectedVersion` and fails with `VERSION_CONFLICT` if the work moved. `work_event(work_id, revision)` is unique. | [commands.ts](../server/work/commands.ts#L222) |
| Units | Whole `EA`, 1 to 10,000. No fractions, no other unit. | [contracts.ts](../shared/contracts.ts) |
| Identifiers | SKUs, bins, barcode aliases and references are text. `00042` stays `00042`. Only an exact SKU or alias matches a pick. | [transitions.ts](../server/work/transitions.ts#L65) |
| Source references | A manual release stores source release, order and revision as given by the releaser, and is unique per business. | [migrations/001-work.sql](../migrations/001-work.sql) |
| Receipt replay | Receipts answer for 7 days. The phone retries for 24 hours. Reconciliation can still find committed evidence after 7 days. | [commands.ts](../server/work/commands.ts#L50) |
| Session | 12 hours total, 30 minutes idle. | [session.ts](../server/identity/session.ts#L59) |
| **Claim** | **No timer.** A claim ends only by `claim.release`, `claim.reassign` or `work.cancel`. Finishing the pick leaves the claim row open, so `Mine` includes completed work. Session expiry stops the holder acting but does not free the work. | [transitions.ts](../server/work/transitions.ts) |
| Queue snapshot | 60 s, up to 1,000 ids, held in process memory. A restart gives `CURSOR_EXPIRED` and the app reloads the first page. | [queue.ts](../server/work/queue.ts#L28) |

**How an expired attempt closes.** The thing that expires is the pending *operation*, not the claim. After the phone's 24 hours, recovery asks the server to reconcile. If the server committed it, the receipt comes back. If not, it writes one `operation_closure` row bound to the same fingerprint; every later attempt with that key is `OPERATION_CLOSED` so a stale copy can never apply.

**Which receipt a second authorized worker can read.** None of another person's. Receipts and closures are keyed by site, actor and key. A second picker, a supervisor or support user asking for someone else's key gets `RECEIPT_UNAVAILABLE`. What they can read is the work's Activity list: event types and revisions, with actor references only if they may see full detail. After a reassignment the original holder also loses their receipt: the work is no longer visible to them.

## 13. Storage and trust boundaries

```mermaid
flowchart LR
  subgraph Phone["Phone (untrusted for authority)"]
    SS["Secure store: session token"]
    SQ[("SQLite: drafts, pending keys")]
    MEM["Query cache in memory, per session"]
  end
  subgraph Host["Host (trusted)"]
    API["API process: validation, authorization, rate limits, queue snapshots"]
    PG[("PostgreSQL: work, claims, events, receipts, grants")]
  end
  Phone -->|"HTTPS in release, loopback plus adb reverse in debug"| API
  API -->|"runtime role, grant row locked in each transaction"| PG
  Owner["Operator: owner role, migrations, invitations, revocation"] --> PG
```

- The phone is never trusted to say who it is or what it may do. Every request carries a bearer token; the API re-reads the person, session and site grant row inside the same transaction as the command.
- Debug builds allow cleartext loopback for development only. Release builds need HTTPS, block backup and transfer, and carry no secrets or database URLs.
- Tokens are stored as digests on the server. Passwords are hashed with Argon2id and a random per-account salt ([credentials.ts](../server/identity/credentials.ts)).
- Read caches are keyed by token, site and role set, so a role change or account switch cannot reach old data. `clearReadCache` runs at launch.
- Host operators hold the owner role. The runtime role has only the grants listed in the migrations and cannot alter the schema.

## 14. Independent observation

Each outcome can be checked without the app, using the owner connection (read only) against the same database:

```sql
-- picked units for an order, by line
SELECT l.sku, l.picked_units, l.approved_units FROM work_line l JOIN work w ON w.id = l.work_id WHERE w.source_order = :order;
-- audit trail, one row per revision, with reason codes
SELECT revision, type, actor, details FROM work_event WHERE work_id = :work ORDER BY revision;
-- exactly one receipt for an operation key; closures should be absent for committed keys
SELECT command, receipt FROM operation_receipt WHERE operation_id = :key;
SELECT closed_at FROM operation_closure WHERE operation_id = :key;
-- shortage units by reason, the same sum the report shows
SELECT details->>'reasonCode' AS code, sum((details->>'units')::int) FROM work_event
WHERE type = 'line.shortage' AND work_id IN (SELECT id FROM work WHERE site_id = :site) GROUP BY 1;
```

The tests use these oracles instead of trusting API replies: `recovery-boundaries.test.ts` re-queries `work_line`, `work_event`, `operation_receipt` and `operation_closure` after interruptions, restarts and revocations, and `exception-reasons.test.ts` compares the report with the grouped SQL.

## 15. Guided code walkthrough

Follow one pick, in the order the bytes travel:

1. **Pick the form fields.** [action-fields.ts](../src/features/action-fields.ts#L26) `creator.pick` turns the form into `{ tail, payload }`, and `workOperation` ([L95](../src/features/action-fields.ts#L95)) adds `expectedVersion` from the detail the worker is looking at.
2. **Make the key and persist intent.** [device.ts `sendOperation`](../src/data/device.ts#L154) inserts the pending row *before* any network call, so a crash keeps the key.
3. **Send.** [client.ts `request`](../src/data/client.ts) sets `Idempotency-Key` and a 4.9 s timeout. A timeout or offline error is *not* treated as a rejection; only a definite 4xx settles the pending row.
4. **Admit.** [http.ts `createApi`](../server/http.ts#L59) checks host and origin, body size and rate limits; [api.ts `createDispatcher`](../server/api.ts#L19) authenticates the token and routes `/v1/sites/{id}/...`.
5. **Route and validate.** [routes.ts](../server/work/routes.ts#L32) finds the command, parses the body with the shared Zod schema from [contracts.ts](../shared/contracts.ts), and names the roles allowed.
6. **Transact.** [commands.ts `changeWork`](../server/work/commands.ts#L222) locks the grant row, takes the advisory lock for the key, locks the work row, then replays an existing receipt, checks the revision, and finally runs the transition.
7. **Apply.** [transitions.ts `pick`](../server/work/transitions.ts#L65) checks the holder, the line, the SKU and the quantity and updates `work_line`.
8. **Record.** `save` writes the `work_event` and `operation_receipt` in the same transaction; the revision is bumped.
9. **Settle.** Back in `sendOperation`, a matching `operationId` deletes the pending row and the pick draft.
10. **Observe.** Detail refetches; the same numbers are in `work_line` and `work_event`.

## 16. Extension exercise

**Add a shortage reason, `mislabelled`, end to end.**

1. In [shared/contracts.ts](../shared/contracts.ts) add `"mislabelled"` to `shortageReason`. TypeScript now flags every place that must handle it.
2. Add `"mislabelled": "Mislabelled item"` to [public/orderflow.model.json](../public/orderflow.model.json) and the code to `choiceFields.shortage` in [action-fields.ts](../src/features/action-fields.ts).
3. Add `mislabelled` to the enum in [openapi.yaml](openapi.yaml) (three places).
4. In [tests/exception-reasons.test.ts](../tests/exception-reasons.test.ts) send one shortage with `reasonCode: "mislabelled"` and assert the grouped SQL oracle and `report.shortageByReason` both include `{ mislabelled: <units> }`.

**Check.** The new assertion fails first (the old code rejects the value with `INVALID_INPUT`). After the change:

```powershell
npm.cmd run typecheck
node --env-file=.local/test.env --test tests/exception-reasons.test.ts
```

passes, and no migration is needed because the code lives in `work_event.details`.

## 17. Cross-system prerequisites

Nothing below is built. Each item says who must provide what, and the check that would let the dependent control be turned on. Until then the control stays absent and screens say "Stock, sales and refund status unavailable".

| Dependency | Owner | Observed today | Required shape | Acceptance check |
| --- | --- | --- | --- | --- |
| **FulfillOps work and actions** (read-only inspection of `FulfillOps/fulfillops-backend` at `3e779ec`) | FulfillOps | `GET /summary`, `/orders`, `/orders/:id`, `/returns`, `POST /orders/:id/actions` with `Idempotency-Key`. Role comes from a demo-session cookie. Idempotency is an in-memory map capped at 1,000. No employee, business or site on an order, and no durable claim. | Authenticated employee reference. Business and site on every order. A durable claim record with an owner and a version. Idempotency stored with the order. | Two employees claim one FulfillOps order; exactly one durable claim exists after a service restart, attributed to the right employee and site. |
| **CommerceHub orders** | CommerceHub | A site-scoped release event with line identifiers is not published. | Order and line references with business and site grants, quantities and a revision. | Release the same order twice; exactly one OrderFlow work item exists, keyed by the source reference with leading zeros preserved. |
| **StockSync inventory** | StockSync | No consume or return-disposition receipt for an OrderFlow shipment or return. | Scoped read with product mapping, unit, site, quantity, revision and observation time; stable effect keys. | A returned unit marked eligible for restock review changes StockSync's on-hand exactly once, and only when StockSync posts it. |
| **PayBridge or the originating sales service** | Payments owner | No read-only refund-status projection with a verified order mapping. | Refund status by source order, read only. | A return with no refund shows "refund unknown", never "refunded". |
| **Supabase sign-in (Google, Microsoft, Apple, Facebook)** | Product owner (provider accounts and callbacks) | Not implemented. Sign-in is staff ID and password. | One issuer, closed sign-up, stable issuer and subject mapped to an operator-provisioned person. No grant from a matching email. API verifies issuer, signature, audience and expiry on every route including receipt replay. | An unprovisioned person signs in at the provider and gets no identity in the closed pool and no site grant; a provisioned one gets exactly the grants the operator set; revoking the grant fails the next request, including replay. |
| **Neon PostgreSQL behind an HTTPS API** | Product owner (account) and operator | The hosted entry point and runtime role exist and were rehearsed on local PostgreSQL only. Not qualified against Neon. | Dedicated runtime and migration roles, TLS verification, one connection per transaction, region and quota proof. | Two pickers race one order on Neon and exactly one receipt wins; restore into a clean target reconciles counts. |

See [infrastructure and cost](INFRASTRUCTURE-AND-COST.md) for the $0 hosting estimate and cutover plan.

[Data ownership and migration](04-DATA-AND-API-CONTRACTS.md) · [Operational privacy](05-SECURITY-AND-PERMISSIONS.md) · [Release evidence](RELEASE-EVIDENCE.md)
