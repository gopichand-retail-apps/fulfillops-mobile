# OrderFlow

**Pick, pack and hand off warehouse orders from a phone, and keep a record that survives a dropped connection.**

OrderFlow is for the people on a warehouse floor: the **picker** who takes an order and walks the bins, the **packer** who seals it, the **handoff clerk** who gives it to a customer or carrier and checks returns, and the **shift lead** who releases work, settles shortages and reads the day's numbers. Each tap records one fact (who did what, to which order, at what revision), so two people cannot take the same order and a lost signal cannot double-count a pick.

![The work queue on an Android phone. Filter buttons run across the top. One order is Packed and one is Claimed.](docs/evidence/orderflow-queue-states.png)

*The queue for one site. Filters narrow it to available, your own, shortage, packed or handed-over work. This is a debug build, so the round Tools button belongs to the development client.*

## Who commits what today

OrderFlow keeps its own warehouse records in its own PostgreSQL database, behind its own API in this repository (`server/`, `migrations/`). A shift lead releases orders into it by hand. It is **not** connected to the FulfillOps web app, to CommerceHub orders, to StockSync inventory or to PayBridge payments; those are separate applications with their own owners (see [what is and is not connected](#what-is-and-is-not-connected)).

In practice that means:

- OrderFlow is the system of record for *who claimed, picked, packed and handed off* an order, and for *what a return inspection found*.
- It does **not** change stock levels and it does **not** issue refunds. See [three different things](#three-different-things-inspection-inventory-and-refund).

## Your first task: claim an order and pick it

1. **Sign in** with your staff ID and choose your site. Your site shows the roles you hold there; the buttons you see follow those roles.
2. In the queue, open **Available** and tap **Work details** on an order.
3. Tap **Claim work**, then **Confirm**. The order is now yours; nobody else can claim it or pick against it.

![Order SO-521ec7-1 after the claim. A Committed notice sits above the Confirm pick, Report shortage, Release claim, Reassign picker and Cancel work buttons. Activity lists Claim granted at revision 2.](docs/evidence/orderflow-claimed.png)

*After a claim: **Committed**, revision 2, and a "Claim granted" line in Activity.*

4. Tap **Confirm pick**. Choose the line, enter the quantity, then scan the barcode or type the SKU or barcode exactly as printed. Leading zeros matter: `00042` is not `42`. Tap **Confirm**.

![The same order after a pick. Line 00042 shows 2/2 EA picked, line LX-22 shows 0/3 EA, and Activity lists Pick confirmed at revision 3.](docs/evidence/orderflow-pick-result.png)

*The visible result: `00042 · 2/2 EA`, and "Pick confirmed" at revision 3. The same fact is stored once on the server, with an audit event you can query independently.*

If the phone's camera is blocked or unavailable, type the barcode. Manual entry is always offered.

## When something is short

Tap **Report shortage**, choose the line and quantity, write what you saw, and pick a **shortage reason**: *Not found in bin*, *Damaged*, *Wrong bin* or *Other*. The reason code is stored with the event, shown in the order's Activity list, and counted by reason in the shift lead's report.

![The shortage form. Quantity is 1, the reason text reads Bin A-14 empty at cycle check, and Not found in bin is selected among four reason buttons.](docs/evidence/orderflow-shortage-reason.png)

*The shortage form with the reason buttons.*

![Activity for the order lists Shortage reported at revision 4 with the reason Not found in bin, above Pick confirmed at revision 3.](docs/evidence/orderflow-shortage-recorded.png)

*The shortage appears in Activity with its reason. The order moves to **Shortage** until a shift lead chooses to wait for stock or approve a reduced quantity.*

The shift lead's **Operations report** shows picks, shortages by reason, average release-to-handoff time, and unresolved return units for the last seven days at the site.

![The Operations report card. Committed picks 12, Reported shortages 2, Unresolved return units 1, then Not found in bin 1 and Damaged 1.](docs/evidence/orderflow-report.png)

*The report for the shift lead role. Older shortages recorded before reason codes were added count under **Other**.*

## When the signal drops

Every change you send carries a one-time key made on your phone before it leaves. If the reply is lost, the phone still has the key. The order screen shows **Confirmation pending** with the key and a **Recover operation** button. Recovery asks the server what happened to *that exact key*:

- If it was committed, you get the original receipt back. Nothing is sent twice.
- If it never arrived, recovery either delivers it once or, after the retry window, records that it was closed without a change so a late copy can never land later.

![Packed order SO-521ec7-4 with the service unreachable. A Saved view warning is shown with its time. A Confirmation pending card shows the operation key and a Recover operation button.](docs/evidence/orderflow-interrupted.png)

*A handoff was confirmed while the service was down. The saved view is dated, new actions on this order are held, and **Recover operation** is the only way forward.*

![The same order after recovery. It is now Handed over at revision 6 with a Committed notice and Physical handoff recorded in Activity.](docs/evidence/orderflow-recovered.png)

*After the service returned: one tap on **Recover operation** and the order is **Handed over**, with one handoff record.*

You may sign out with unresolved work. It stays sealed to you and your site, so another person using the same phone cannot see or replay it.

## Returns: receipt, inspection and disposition

For a handed-over order, a handoff clerk or shift lead can **Open return** for units of a line, the clerk can **Record receipt** and **Record inspection** (intact, opened, damaged or unknown), and a shift lead can **Record disposition** (quarantine, eligible for restock review, or rejected). Returns are listed a page at a time, so a large order stays responsive.

![A handed-over order whose return has been inspected. The Returns list shows the return as Inspected with 00042, 1 EA, and Activity shows Return inspected at revision 9.](docs/evidence/orderflow-return-inspected.png)

*An inspected return: status **Inspected**, "Return inspected" in Activity.*

### Three different things: inspection, inventory and refund

| What you record | What it means | What OrderFlow does with it |
| --- | --- | --- |
| **Inspection outcome** (intact, opened, damaged, unknown) | What a person observed about the returned item. | Stored on the return with the actor and time. |
| **Disposition** (quarantine, eligible for restock review, rejected) | What the lead decided to do with it. "Eligible for restock review" is a recommendation, and only an *intact* item may be marked so. | Stored on the return. It does not put anything back on a shelf. |
| **Inventory movement** | A change in on-hand stock at a site. | **Not done here.** StockSync owns inventory. A warehouse state change never posts a movement. |
| **Refund** | Money returned to the customer. | **Not done here.** The originating sales service or PayBridge owns that. Inspecting or dispositioning a return never issues one. |

## How it is put together

| Piece | What it is | Who runs it | Where its data lives |
| --- | --- | --- | --- |
| **Phone app** | React Native / Expo (Android tested; iOS bundles but is untested on a device) | Each worker | Session token in the phone's secure store. Drafts and pending operations in a local SQLite file. On sign-out the drafts are discarded; only unresolved pending operations stay, sealed to you and your site. |
| **OrderFlow API** | Node.js 24, TypeScript, on loopback `127.0.0.1:5761` for local use | Whoever hosts the site (today: a developer or the IT operator) | Stateless apart from short-lived queue snapshots and rate-limit windows held in the process. |
| **PostgreSQL 18** | The only database. One writer for work, history, receipts and grants | The same host operator | Dedicated cluster on `127.0.0.1:5763`, separate IT and test databases. |
| **Metro** (development only) | Serves the app's JavaScript to a debug build | Developer | n/a |

Start them in this order: **PostgreSQL → migrations → API → readiness check → Metro → emulator or phone → app**. The API refuses to report ready until the database schema is exactly the version it expects.

### Configuration names

| Name | Used by | Meaning |
| --- | --- | --- |
| `ORDERFLOW_ENV` | API, migrator, operator | `it` or `test` locally. `rehearsal`, `staging` or `production` select the hosted TLS profile, which fails closed if its settings are missing. |
| `ORDERFLOW_DATABASE_URL` | API | The runtime database role. It cannot change the schema. |
| `ORDERFLOW_MIGRATION_URL` | Migrator, operator, tests | The owner role. Keep it out of the API process. |
| `EXPO_PUBLIC_ORDERFLOW_ORIGIN` | App | The HTTPS API origin for release builds. Debug builds default to `http://127.0.0.1:5761`. |
| `ORDERFLOW_DEBUG` | Expo prebuild and Metro | `1` selects the development package `com.orderflowmobile.app.dev`. |

Hosted and Android release settings (`ORDERFLOW_DATABASE_CA_FILE`, `ORDERFLOW_HTTPS_*`, `ORDERFLOW_ANDROID_*`) are described in [build and release](docs/07-MOBILE-BUILD-AND-RELEASE.md) and [infrastructure and cost](docs/INFRASTRUCTURE-AND-COST.md). Secrets stay in ignored `.local/` files or a protected store, never in the app.

### Local first run

Use Node 24.15.0, npm 11.12.1, PostgreSQL 18.7 tools, JDK 17, Android SDK 37, NDK 27.1.12297006 and CMake 3.31.6. Give OrderFlow its own loopback cluster, staff accounts and emulator. Check ports first and never stop a listener you did not start.

```powershell
node ..\..\scripts\check-ports.mjs 5761 5762 5763
npm.cmd ci
.\tools\local-db.ps1 -PgBin '<local PostgreSQL bin directory>'   # cluster, roles, databases, migrations
npm.cmd run api                                                   # leave running; listens on 127.0.0.1:5761
```

In a second terminal, confirm the service is ready (HTTP 200 and `{"status":"ok"}`), then create the first people. Put a synthetic owner password of at least 12 characters in `.local/owner-password.txt` first and remove it afterward.

```powershell
curl.exe -s http://127.0.0.1:5761/readyz
npm.cmd run operator -- bootstrap "OrderFlow IT" "North distribution" "America/Chicago" "orderflow-owner"
npm.cmd run operator -- invite '<site UUID from bootstrap>' floor-lead supervisor,picker,packer,handoff
npm.cmd run operator -- invite '<site UUID>' picker-one picker
```

Each invitation is a single-use code in a private file under `.local/`. In the app choose **Redeem invitation**, set a password, then sign in with the staff ID. A shift lead then taps **New release** to enter an order by hand, or you can use the seeded data in the tests. Revoke someone with `npm.cmd run operator -- revoke '<site UUID>' '<staff ID>'`; their next request is denied and their open screens clear.

### Run on an Android emulator (Expo development client)

Verify the emulator's identity before using it, and forward only that serial.

```powershell
$env:ORDERFLOW_DEBUG = '1'
$env:EXPO_NO_TELEMETRY = '1'
npm.cmd exec -- expo prebuild --clean --platform android --no-install
Push-Location android
.\gradlew.bat --init-script ..\tools\windows-cmake.init.gradle :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=2 --console=plain
Pop-Location
npm.cmd run start
```

```powershell
adb -s <emulator-serial> emu avd name
adb -s <emulator-serial> reverse tcp:5761 tcp:5761
adb -s <emulator-serial> reverse tcp:5762 tcp:5762
adb -s <emulator-serial> install android/app/build/outputs/apk/debug/app-debug.apk
adb -s <emulator-serial> shell am start -a android.intent.action.VIEW -d 'exp+orderflow://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A5762' com.orderflowmobile.app.dev
```

The API uses `127.0.0.1:5761`, Metro `5762` and PostgreSQL `5763`. A phone cannot reach a loopback API, so the debug path relies on the `adb reverse` mappings above. A release build needs an approved HTTPS origin; see [build and release](docs/07-MOBILE-BUILD-AND-RELEASE.md).

### Checks

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd run coverage        # real PostgreSQL; enforces 90% line, branch and function gates
```

Measured results, the dataset and what could not be run are recorded in [release evidence](docs/RELEASE-EVIDENCE.md).

## Offline and weak-signal behavior

- **Reading:** a screen that cannot refresh keeps the last data it loaded and labels it **Saved view · refresh before acting** with its time. A site that is denied hides its data instead.
- **Changing:** every change needs the service. Nothing is queued silently in the background. A change that did not get a reply stays as **Confirmation pending** and blocks a second change on that task until you recover it.
- **Picking:** you can save a pick **draft** on the phone and restore it later. A draft is not a pick until you confirm it online.
- **Restart:** the pending key survives closing the app and restarting the phone. The phone retries for 24 hours; the server can answer for a key for 7 days; after that, recovery asks the server for the committed record, or has it close the key without a change.
- **Sessions:** a session ends after 30 minutes without use or 12 hours in total. **A claim does not end by time.** It ends only when the picker releases it (possible only before the first pick) or a shift lead reassigns or cancels the work. Finishing the pick does not end the claim record, so **Mine** also lists your completed orders. Check claims at shift change.

## What is and is not connected

| Capability | Status | Plain meaning |
| --- | --- | --- |
| Manual release of work, claim, pick, shortage, pack, handoff, returns, report | **Available** | Works today against OrderFlow's own database. |
| Staff sign-in with operator-issued invitations | **Available** | A person exists only if an operator invited them. There is no public sign-up. |
| Sign-in with Google, Microsoft, Apple or Facebook | **Proposed** | Not built. It needs the owner to set up an identity issuer and register callbacks. |
| Orders from CommerceHub | **Proposed** | Not connected. It needs a site-scoped release event with order and line references. |
| Work from FulfillOps | **Proposed** | Not connected. FulfillOps currently keeps its work in process memory, with no per-employee claim record to rely on. |
| Stock movements in StockSync | **Proposed** | Not connected. OrderFlow never posts a movement. |
| Refunds through PayBridge or the sales service | **Proposed** | Not connected. OrderFlow never issues a refund. |
| Carrier labels and tracking | **Not planned here** | A handoff records what a person observed, not a carrier event. |

The screens say so directly: **Stock, sales and refund status unavailable.**

## The next most valuable improvement

**Show shift leads claims that have gone quiet.** Today a claimed order holds its picker until someone releases it, so one forgotten claim can hide an order from everyone else. A "claimed with no activity for N minutes" flag with a one-tap reassign would shorten release-to-handoff time without touching any other system.

It would be demonstrated by the report the app already produces: on a synthetic shift with deliberately abandoned claims, the number of orders stuck in *Claimed* beyond the threshold, and the average release-to-handoff minutes, should fall once leads act on the flag, with every reassignment visible in Activity.

## Workspace

- `src/` native screens, navigation and device adapters. `server/`, `shared/` and `migrations/` hold the REST API, runtime schemas and PostgreSQL schema. `tests/` covers real-engine workflows, concurrency and recovery.
- `docs/handoff/` preserves the owner-supplied inputs byte for byte.
- [Architecture and use cases](docs/03-ARCHITECTURE.md) · [API](docs/openapi.yaml) · [Acceptance](docs/06-TEST-AND-ACCEPTANCE.md) · [Release evidence](docs/RELEASE-EVIDENCE.md) · [Cost register](docs/INFRASTRUCTURE-AND-COST.md)

The local preview uses synthetic records only. Live sales, inventory, refunds, carrier integrations and employee deployment each need reviewed ownership and environment evidence.
