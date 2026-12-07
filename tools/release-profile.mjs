import { existsSync, statSync } from "node:fs"
import { isAbsolute } from "node:path"

export function releaseOrigin(value, rehearsal = false) {
  const origin = URL.parse(value ?? "")
  const message = "OrderFlow requires a canonical HTTPS API origin without a path or credentials."
  if (origin?.protocol !== "https:" || origin.origin !== value) throw new Error(message)
  if (rehearsal) {
    if (origin.hostname !== "127.0.0.1" || !origin.port)
      throw new Error("Use an explicit loopback rehearsal port.")
  } else {
    const labels = origin.hostname.split(".")
    const dns = labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    if (
      !dns ||
      labels.length < 2 ||
      !/[a-z]/.test(labels.at(-1)) ||
      /\.(localhost|local|invalid|test|example|internal|lan|home|onion)$/.test(origin.hostname) ||
      /(?:^|\.)(example\.(com|net|org)|nip\.io|sslip\.io|localtest\.me)$/.test(origin.hostname)
    ) {
      throw new Error("OrderFlow store origin must identify an approved public DNS host.")
    }
  }
  return origin
}

function file(env, key) {
  const value = env[key]
  if (!value || !isAbsolute(value) || !existsSync(value) || !statSync(value).isFile()) {
    throw new Error(`Provide a protected absolute file path in ${key}.`)
  }
  return value
}

export function androidRelease(env) {
  const profile = env.ORDERFLOW_ANDROID_PROFILE
  if (profile === undefined) return undefined
  if (!["store", "rehearsal"].includes(profile) || env.ORDERFLOW_DEBUG === "1") {
    throw new Error("Select an OrderFlow Android release profile without debug mode.")
  }
  const rehearsal = profile === "rehearsal"
  const packageId = env.EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID ?? ""
  const disposable = /(?:^|\.)(dev|it|test|preview|staging|rehearsal)(?:\.|$)/.test(packageId)
  if (
    !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){2,}$/.test(packageId) ||
    (rehearsal ? packageId !== "com.orderflowmobile.app.rehearsal" : disposable)
  ) {
    throw new Error("Set EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID to the identity approved for this profile.")
  }
  const version = env.ORDERFLOW_ANDROID_VERSION_CODE ?? ""
  const previous = env.ORDERFLOW_ANDROID_PREVIOUS_VERSION_CODE ?? ""
  const versionCode = Number(version)
  if (
    !/^[1-9][0-9]{0,9}$/.test(version) ||
    !/^(?:0|[1-9][0-9]{0,9})$/.test(previous) ||
    versionCode > 2100000000 ||
    versionCode <= Number(previous)
  ) {
    throw new Error("Set the Android version code above the explicitly recorded previous version code.")
  }
  const origin = releaseOrigin(env.EXPO_PUBLIC_ORDERFLOW_ORIGIN, rehearsal).origin
  const keystore = file(env, "ORDERFLOW_ANDROID_KEYSTORE")
  if (
    /debug\.keystore$/i.test(keystore) ||
    !env.ORDERFLOW_ANDROID_KEY_ALIAS ||
    env.ORDERFLOW_ANDROID_KEY_ALIAS.toLowerCase() === "androiddebugkey" ||
    !env.ORDERFLOW_ANDROID_KEYSTORE_PASSWORD ||
    !env.ORDERFLOW_ANDROID_KEY_PASSWORD
  ) {
    throw new Error("Provide the protected Android release signing environment.")
  }
  const trust = rehearsal ? file(env, "ORDERFLOW_ANDROID_REHEARSAL_CA") : undefined
  return { profile, packageId, versionCode, origin, trust }
}
