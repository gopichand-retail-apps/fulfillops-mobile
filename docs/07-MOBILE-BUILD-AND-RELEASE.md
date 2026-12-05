# Local build and operations

Use Node 24.15.0, npm 11.12.1, PostgreSQL 18.7 tools, JDK 17, Android SDK/build-tools 37, NDK 27.1.12297006 and CMake 3.31.6 for the verified Windows build. Expo 58.0.26, React Native 0.88.1, React 19.3.0 and native modules are locked in `package-lock.json`. [Expo SDK compatibility](https://docs.expo.dev/versions/v58.0.0/)

## Dedicated local IT setup

From OrderFlow, put the workspace Node directory first on PATH. Set `ANDROID_SDK_ROOT` to the task's `ANDROID_HOME`. Probe ports before launching. Existing task-owned listeners can be reused after checking their identity and readiness.

```powershell
node ..\..\scripts\check-ports.mjs 5761 5762 5763
npm.cmd ci
.\tools\local-db.ps1 -PgBin '<local PostgreSQL bin directory>'
npm.cmd run api
```

The database setup creates an app-owned cluster at `127.0.0.1:5763` with separate IT and test databases. It writes ignored connection settings and applies checksummed migrations. Install compatible binaries separately or point to an existing verified local binary directory. The API listens on `127.0.0.1:5761`. Check `/readyz` before starting the client. It returns HTTP 200 with `status: ok` when the expected schema is available.

For first use, place a chosen synthetic owner password of at least 12 characters in `.local/owner-password.txt`. Keep it private. Bootstrap once and use the printed site ID to create an invitation. Remove the password input file after bootstrap is verified.

```powershell
npm.cmd run operator -- bootstrap "OrderFlow IT" "North distribution" "America/Chicago" "orderflow-owner"
npm.cmd run operator -- invite '<site UUID>' floor-operator supervisor,picker,packer,handoff
```

Open the invitation file in `.local/` privately. Redeem it in the app, set a password, then sign in as the invited staff ID. Assign smaller role sets for distinct staff accounts. Revoke a grant with `npm.cmd run operator -- revoke '<site UUID>' '<staff ID>'`. If a synthetic first owner already exists, use its dedicated operator setup.

## Connected Android development profile

Generate the native Android project with `ORDERFLOW_DEBUG=1`. Run the Gradle wrapper from `android/` and start Metro from the OrderFlow root with the same environment. The following build targets the named x86_64 emulator.

```powershell
$env:ORDERFLOW_DEBUG = '1'
$env:EXPO_NO_TELEMETRY = '1'
npm.cmd exec -- expo prebuild --clean --platform android --no-install
Push-Location android
.\gradlew.bat --init-script ..\tools\windows-cmake.init.gradle :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=2 --console=plain
Pop-Location
npm.cmd run start
```

From a second terminal, verify the AVD name and then apply the explicitly scoped mappings. This checkout used the `OrderFlow_IT_API35` AVD on `emulator-5590`.

```powershell
adb -s emulator-5590 emu avd name
adb -s emulator-5590 reverse tcp:5761 tcp:5761
adb -s emulator-5590 reverse tcp:5762 tcp:5762
adb -s emulator-5590 install android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5590 shell am start -a android.intent.action.VIEW -d 'exp+orderflow://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A5762' com.orderflowmobile.app.dev
```

Enter a synthetic manual release, select it in the queue and claim it as a picker. Choose the line and confirm the manual SKU or use the camera where available. Packing, observed handoff and return dispositions depend on current grants and committed quantities.

## Standalone Android preview

Generate with `ORDERFLOW_DEBUG=0` in the same commands and run `:app:assembleRelease` instead. Pass `"-PreactNativeArchitectures=arm64-v8a,x86_64"` to the Gradle wrapper to include both supported preview ABIs. The resulting `.it` APK contains the JS bundle and uses the template development certificate for local preview. The preview requires an approved HTTPS origin to connect. The local loopback workflow therefore uses the development profile above. A production signing key or wider distribution needs a reviewed release identity and channel. [Android signing](https://developer.android.com/studio/publish/app-signing)

To verify a new APK, use `apksigner verify --verbose --print-certs`, `aapt dump badging`, `aapt dump xmltree` and `Get-FileHash -Algorithm SHA256`. Install the exact verified bytes on the named AVD and cold-launch with Metro stopped. Keep artifacts under `.local/artifacts/` with a checksum. Compare clean builds and rehearse upgrade with a matching signature before operational release.

## Android store and rehearsal profiles

Use a fresh source checkout, the frozen lockfile and the pinned SDK above. Expo generates the native project from `app.config.mjs`. Keep the private values in the build process environment. The build has no cloud dependency.

| Setting | Store value |
| --- | --- |
| `ORDERFLOW_ANDROID_PROFILE` | `store`. Leave `ORDERFLOW_DEBUG` unset. |
| `EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID` | Permanent owner-approved Play ID. This is also the app's public deep-link scheme. |
| `ORDERFLOW_ANDROID_VERSION_CODE`, `ORDERFLOW_ANDROID_PREVIOUS_VERSION_CODE` | New code and the greatest code already used for the ID. Use previous code `0` after verifying a new ID. |
| `EXPO_PUBLIC_ORDERFLOW_ORIGIN` | Approved canonical HTTPS origin, before the first path slash. This value ships in the app. |
| `ORDERFLOW_ANDROID_KEYSTORE`, `ORDERFLOW_ANDROID_KEY_ALIAS`, `ORDERFLOW_ANDROID_KEYSTORE_PASSWORD`, `ORDERFLOW_ANDROID_KEY_PASSWORD` | Absolute path and protected signing inputs. The owner compares the resulting signer with Play's registered upload certificate. |

```powershell
$env:EXPO_NO_TELEMETRY = '1'
$env:EXPO_NO_DOTENV = '1'
npm.cmd ci
npm.cmd exec --no -- expo prebuild --platform android --no-install
Push-Location android
.\gradlew.bat --init-script ..\tools\windows-cmake.init.gradle :app:bundleRelease -PreactNativeArchitectures=arm64-v8a --max-workers=3 --console=plain
Pop-Location
java -jar <bundletool.jar> validate --bundle=android/app/build/outputs/bundle/release/app-release.aab
```

The local rehearsal sets `ORDERFLOW_ANDROID_PROFILE=rehearsal`, uses `com.orderflowmobile.app.rehearsal`, and trusts only the supplied `ORDERFLOW_ANDROID_REHEARSAL_CA` for its HTTPS loopback host. Sign with a disposable key and include `x86_64` when exercising the emulator. Rehearsal credentials and build output belong in the ignored private workspace. Use only the store profile and registered upload key for an authorized Play submission. Play signs installed APKs with its separate app-signing key. [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756)

Compare the AAB and generated APK package, target, version, signer, permissions and bundled SDKs with the release record. Inspect every native library's ELF alignment and the bundletool ZIP alignment, then verify the generated APK and the actual 16 KB runtime. Record a same-key versionCode upgrade and state reconciliation before admitting a candidate to the test track. [Target API](https://support.google.com/googleplay/android-developer/answer/11926878) · [16 KB page sizes](https://developer.android.com/guide/practices/page-sizes)

### Store listing, reviewer access and Data safety draft

| Listing promise | Journey in the signed app |
| --- | --- |
| Prepare a manual release and claim work for your site | Sign in with a supervisor grant to release work and a picker grant to claim it. |
| Scan or type the SKU, record picked quantities and verify a package | Open claimed work, pick a line, enter a matching SKU or use the camera, then verify and seal as packer. |
| Record observed handoffs and partial returns | Confirm the actual pickup, open a return for an eligible line, page to it and record receipt or inspection. |
| View status with site-limited support access | Sign in with the support role and open a redacted work view or activity page. |

Provide a synthetic reviewer site, staff sign-in, role-appropriate inventory and a one-unit return via Play Console app access after approval. The likely audience is adult staff in participating organizations. The owner chooses managed-private or public distribution, completes rating and audience forms, confirms tester eligibility, and provides official privacy and support URLs. Use screenshots from the candidate app with synthetic data. [Play testing](https://support.google.com/googleplay/android-developer/answer/14151465)

Declare actual collection for an operational deployment. Staff ID, invitation/password submission, session and work observations go over HTTPS to the deployment's OrderFlow API. Work includes order and item references, units and staff activity. Review the Play forms for user IDs, app activity, and any other data types represented by the approved deployment's records. Camera decodes optional barcodes on the device. Only the confirmed code enters the work request. SecureStore holds the session, SQLite holds scoped draft and recovery data, and the API keeps redacted operational logs. Verify transitive SDK transmissions and hosting processors against the exact distributed build before the account owner submits Data safety. [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)

The app supports invitation redemption for administrator-managed staff enrollment. Assess account-deletion requirements for the intended distribution and supply an in-app request path and a public web request path where required. Staff access revocation, historical operational record retention, and personal data deletion have distinct handling. The owner must fill in the support identity, contact, and retention commitments in the [privacy and support draft](PRIVACY-AND-SUPPORT.md). [Account deletion guidance](https://support.google.com/googleplay/android-developer/answer/13327111)

## iOS and shutdown

`npm.cmd run bundle:ios` exports its JS bundle on Windows. On a compatible Mac, use `npm ci` and `npm exec -- expo run:ios` for the native simulator target. Verify app identity, device permissions and signing independently. [Expo local builds](https://docs.expo.dev/guides/local-app-development/)

Stop the API and Metro in their own terminals, remove only the OrderFlow ADB mappings, and use `tools/local-db.ps1 -PgBin <path> -Stop` for the dedicated PostgreSQL cluster. Preserve the cluster and configuration for data retention. Keep private backups with the owner and verify a separate restore with current schema, row counts and audit relationships before using important records.

[Release evidence](RELEASE-EVIDENCE.md) ? [Device matrix](DEVICE-COMPATIBILITY.md)
