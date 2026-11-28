# Native release evidence

## November 28, 2026 · Recovery, authorization and pilot preparation

Source baseline `9be3450` on `main` matched fetched `origin/main`. Checks cover the local OrderFlow changes based on that revision. The existing edits to `AGENTS.md` and untracked `AGENTS.override.md` were present at intake. The dataset uses synthetic staff, two isolated sites, manual releases, claims and picks in the OrderFlow test database. The local environment is Windows, Node 24.15.0, npm 11.12.1 and PostgreSQL 18.7.

| Check | Result |
| --- | --- |
| Baseline regression, `npm.cmd test` | **Failed as expected.** On the baseline API, expired recovery returned `404 ROUTE_UNAVAILABLE` and could not settle the operation. |
| `node --env-file=.local/test.env server/migrate.ts` | **Passed.** Upgraded the isolated test database to schema 3, and a second run verified the migration history. Migration SHA-256 `468527ebd8614e01f3705519cb6f29eb931857ea14251fd3051d0b5399f3e235`. |
| `npm.cmd run coverage` | **Passed.** Real HTTP and PostgreSQL verified durable closure after API restart, prevention of late delivery, a pick racing reconciliation on independent connections, the same receipt after restart and simulated receipt age, and rejection of a changed payload or other picker. The API denied queue, report and detail after site grant removal and returned no old records for the other site. Coverage in the configured scope was 98.94% lines, 93.41% branches and 100% functions. Individual inherited branch gaps remain in queue, records, routes, credentials and operator code. |
| `node --test tests/device-recovery.test.ts` | **Passed.** The device command code used file-backed SQLite with an injected transport. It retained the key after sign-out and module reload, sent no request for a second actor, closed a simulated 25-hour-old undelivered command, and recovered the original receipt after a lost commit response. |
| `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run format:check` | **Passed.** |
| `npm.cmd run bundle:android` | **Passed.** Exported Android Hermes bytecode SHA-256 `f39e135baba893fccabeb003ad5d6f6d474acff55271d21551a5237f43bf9bb4`. This digest identifies the JS bundle. The native development APK used for emulator checks was pre-existing. |
| Android process restart and account switch | **Passed for the pre-delivery case.** On `OrderFlow_IT_API35` (Android 15, API 35, x86_64), ADB drove a pick with a loopback proxy dropping delivery before the API. `adb shell am force-stop` interrupted the app. The debuggable app's SQLite row still held the same UUID and was aged by 25 hours with `adb shell run-as … sqlite3`. The original account signed out with the command unresolved. A second account with a grant for that site saw neither the first account's claimed work nor its pending command in **Recover pending work**. Returning to the original account restored the same key and displayed the recorded closure. PostgreSQL had one closure, zero pick events and zero picked units at revision 2. |
| Android lost response after commit | **Passed.** The loopback proxy recorded HTTP 201 then closed the app connection before delivering the response. After `adb shell am force-stop` and restart, **Recover pending work** displayed the same key and the original receipt at revision 3. PostgreSQL retained one pick event and one picked unit. |
| Android outage and explicit denial | **Passed.** A loopback 503 during refresh retained the previous authorized report and displayed its date and time. Removing the supervisor role while the report was open produced HTTP 403. The app dropped the report metrics and release action and fetched current grants. Revoking the remaining site grant produced HTTP 404 for queue and detail. The loaded detail lost its order reference and pick action. Returning to the queue showed the denial, and entering the other site showed only that site's order. |
| Hosted staging | **Unrun.** Landed a transport-independent dispatcher while retaining the loopback adapter. The [pilot configuration, cost model and rollout](INFRASTRUCTURE-AND-COST.md#hosted-pilot-candidate) record the remaining runtime, transaction, auth, paging and quota checks. |
| Play test track and production | **Unrun.** The existing Android release configuration uses `com.orderflowmobile.app.it`, `orderflow-it`, versionName `0.1.0`, versionCode `1` and the debug signing config. The owner needs to approve the permanent application ID and matching scheme, assign a monotonic versionCode, configure the protected upload key and compare the built AAB and signer with the Play record. The Android candidate requires ARM64, 16 KB verification, release permission and SDK review, approved HTTPS, and install/upgrade and scan checks on physical hardware. [Target API](https://support.google.com/googleplay/android-developer/answer/11926878) · [16 KB support](https://developer.android.com/guide/practices/page-sizes) · [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756) |

Ownership of open checks rests with OrderFlow engineering for hosted runtime, compatible roll-forward, denied-cache regressions and device verification, and with the account owner for hosting eligibility, operations/retention approval and store identity/signing. Incremental spend was $0. Local REST recovery and native UI tests use the manual-source service. FulfillOps, StockSync and PayBridge keep their separate work, stock and payment authority.

## Historical preview

**November 26–27, 2026 · Windows local IT**

| Check | Observed result |
| --- | --- |
| Toolchain | Node 24.15.0, npm 11.12.1, JDK 17.0.19, Gradle 9.4.1, Android SDK/build-tools 37, CMake 3.31.6 and NDK 27.1.12297006. Expo 58 and React Native 0.88.1. |
| Android development APK | `:app:assembleDebug -PreactNativeArchitectures=x86_64` passed. `com.orderflowmobile.app.dev` installed on `OrderFlow_IT_API35`. ADB reverse mapped only the OrderFlow API and Metro. |
| Connected development path | Signed in, opened the site, entered a manual release, recovered the committed receipt after timeout, claimed work, saved a pick draft, force-stopped, reauthenticated as the same user, restored the draft and submitted a one-unit pick. The API confirmed `picking` at revision 3. [Android screenshot](evidence/orderflow-picked.png) |
| Android standalone preview | `:app:assembleRelease` passed for x86_64 and for ARM64 plus x86_64. Installed the final dual-ABI artifact through an isolated ADB server. On November 27, it cold-launched to the native sign-in screen with Metro stopped and port 5762 free. The SHA-256 read from Android's installed APK matched the staged artifact. |
| Package inspection | `com.orderflowmobile.app.it`, versionName `0.1.0`, versionCode `1`, ARM64 and x86_64, minSdk 24, targetSdk 36. Embedded Hermes bundle. V2 development signature verified. Main manifest has backup and cleartext disabled with backup/transfer exclusion resources. |
| Focused Android accessibility and permission checks | The standalone sign-in action remained reachable at approximately 320 dp with dark mode and font scale 2.0. Denying camera permission kept manual barcode input available on the connected development build. |
| iOS | `npm.cmd run bundle:ios` passed. Native build, signing, simulator and hardware checks require Xcode on a compatible Mac. |
| Hardware, upgrade and distribution | Physical ARM64 Android, camera/wedge hardware, VoiceOver/TalkBack, owner signing, approved HTTPS, same-input clean build comparison and previous-version upgrade remain unverified. |

## Local artifact

- [OrderFlow-0.1.0-it-android.apk](../.local/artifacts/OrderFlow-0.1.0-it-android.apk)
- [SHA-256 file](../.local/artifacts/OrderFlow-0.1.0-it-android.apk.sha256)
- SHA-256 `a2055c3784e39c3b765b8026365c174f22e8cca3073d35e1967929edf75f13c4`
- V2 development certificate SHA-256 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`

This is a local emulator preview. The development profile exercises the isolated HTTP API over ADB reverse. The standalone profile uses an authorized HTTPS origin when configured. The cold-launch proof covers installation and rendering with its embedded bundle.

[Build and install steps](07-MOBILE-BUILD-AND-RELEASE.md) · [Device matrix](DEVICE-COMPATIBILITY.md)
