import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { openDatabase } from "../server/db.ts"
import { openHostedDatabase } from "../server/hosted-db.ts"
import { androidRelease, releaseOrigin } from "../tools/release-profile.mjs"

test("store build requires an explicit higher version, release key and canonical HTTPS origin", () => {
  const signing = fileURLToPath(import.meta.url)
  const env = {
    ORDERFLOW_ANDROID_PROFILE: "store",
    EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID: "com.owner.orderflow",
    ORDERFLOW_ANDROID_VERSION_CODE: "2",
    ORDERFLOW_ANDROID_PREVIOUS_VERSION_CODE: "1",
    ORDERFLOW_ANDROID_KEYSTORE: signing,
    ORDERFLOW_ANDROID_KEY_ALIAS: "upload",
    ORDERFLOW_ANDROID_KEYSTORE_PASSWORD: "synthetic",
    ORDERFLOW_ANDROID_KEY_PASSWORD: "synthetic",
    EXPO_PUBLIC_ORDERFLOW_ORIGIN: "https://api.orderflow-owner.com",
  }
  assert.equal(androidRelease({}), undefined)
  assert.deepEqual(androidRelease(env), {
    profile: "store",
    packageId: env.EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID,
    versionCode: 2,
    origin: env.EXPO_PUBLIC_ORDERFLOW_ORIGIN,
    trust: undefined,
  })
  for (const key of Object.keys(env)) {
    if (key !== "ORDERFLOW_ANDROID_PROFILE") assert.throws(() => androidRelease({ ...env, [key]: undefined }))
  }
  assert.throws(() => androidRelease({ ...env, ORDERFLOW_DEBUG: "1" }))
  assert.throws(() =>
    androidRelease({ ...env, EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID: "com.orderflowmobile.app.it" }),
  )
  assert.throws(() => androidRelease({ ...env, ORDERFLOW_ANDROID_PREVIOUS_VERSION_CODE: "2" }))
  assert.throws(() => androidRelease({ ...env, ORDERFLOW_ANDROID_KEY_ALIAS: "androiddebugkey" }))
  for (const origin of [
    "http://api.orderflow-owner.com",
    "https://user@api.orderflow-owner.com",
    "https://api.orderflow-owner.com/orders",
    "https://api.orderflow-owner.com?x=one",
    "https://api.orderflow-owner.com#one",
    "https://127.0.0.1:5771",
    "https://orderflow.example.org",
    "https://orderflow.test",
  ]) {
    assert.throws(() => androidRelease({ ...env, EXPO_PUBLIC_ORDERFLOW_ORIGIN: origin }), origin)
  }
  assert.equal(releaseOrigin("https://127.0.0.1:5771", true).port, "5771")
})

test("hosted PostgreSQL requires the matching direct endpoint and leaves the IT guard intact", async () => {
  const origin = "postgresql://orderflow_app:synthetic@db.orderflow-owner.com/orderflow_staging"
  await openHostedDatabase({ ORDERFLOW_ENV: "staging", ORDERFLOW_DATABASE_URL: origin }, "app").end()
  for (const connection of [
    origin.replace("orderflow_app", "orderflow_owner"),
    origin.replace("orderflow_staging", "orderflow_production"),
    origin.replace("db.", "db-pooler."),
    origin.replace("db.orderflow-owner.com", "127.0.0.1:5763"),
    `${origin}?sslmode=disable`,
  ]) {
    assert.throws(() =>
      openHostedDatabase({ ORDERFLOW_ENV: "staging", ORDERFLOW_DATABASE_URL: connection }, "app"),
    )
  }
  assert.throws(() => openHostedDatabase({ ORDERFLOW_ENV: "it", ORDERFLOW_DATABASE_URL: origin }, "app"))
  assert.throws(() => openDatabase(origin, "app", "test"))
})
