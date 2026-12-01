import { copyFile, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import expoPlugins from "expo/config-plugins"
import { androidRelease } from "./release-profile.mjs"

const { withAndroidManifest, withAppBuildGradle, withDangerousMod } = expoPlugins

export default function withOrderFlowRelease(config) {
  const release = androidRelease(process.env)
  if (!release) throw new Error("Missing OrderFlow Android release profile.")
  config = withAppBuildGradle(config, (mod) => {
    const debug = "signingConfig signingConfigs.debug"
    const sign = "signingConfig signingConfigs.orderflowRelease"
    const contents = mod.modResults.contents
    if (contents.includes(sign) && contents.includes("        orderflowRelease {")) return mod
    const signingSlot = contents.lastIndexOf(debug)
    if (
      mod.modResults.language !== "groovy" ||
      !contents.includes("    signingConfigs {") ||
      signingSlot < 0 ||
      signingSlot === contents.indexOf(debug)
    ) {
      throw new Error("Review the Expo Gradle signing template before generating a release project.")
    }
    mod.modResults.contents = (
      contents.slice(0, signingSlot) +
      sign +
      contents.slice(signingSlot + debug.length)
    ).replace(
      "    signingConfigs {",
      `    signingConfigs {
        orderflowRelease {
            if (System.getenv('ORDERFLOW_ANDROID_PROFILE') != '${release.profile}' ||
                System.getenv('EXPO_PUBLIC_ORDERFLOW_ORIGIN') != '${release.origin}' ||
                System.getenv('ORDERFLOW_ANDROID_VERSION_CODE') != '${release.versionCode}' ||
                System.getenv('EXPO_PUBLIC_ORDERFLOW_ANDROID_PACKAGE_ID') != '${release.packageId}') {
                throw new GradleException('Regenerate the OrderFlow native project for the requested release settings.')
            }
            def load = { name ->
                def value = System.getenv(name)
                if (!value) throw new GradleException("Missing OrderFlow release setting: " + name)
                value
            }
            storeFile file(load('ORDERFLOW_ANDROID_KEYSTORE'))
            storePassword load('ORDERFLOW_ANDROID_KEYSTORE_PASSWORD')
            keyAlias load('ORDERFLOW_ANDROID_KEY_ALIAS')
            keyPassword load('ORDERFLOW_ANDROID_KEY_PASSWORD')
            if (!storeFile.isFile() || storeFile.name.equalsIgnoreCase('debug.keystore') ||
                keyAlias.equalsIgnoreCase('androiddebugkey')) {
                throw new GradleException('OrderFlow requires a release keystore.')
            }
        }`,
    )
    return mod
  })
  if (!release.trust) return config
  const ca = release.trust
  return withDangerousMod(
    withAndroidManifest(config, (mod) => {
      const application = mod.modResults.manifest.application?.[0]
      if (!application) throw new Error("Android application manifest is missing.")
      application.$["android:networkSecurityConfig"] = "@xml/orderflow_rehearsal_network"
      return mod
    }),
    [
      "android",
      async (mod) => {
        const resources = join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res")
        await mkdir(join(resources, "raw"), { recursive: true })
        await mkdir(join(resources, "xml"), { recursive: true })
        await copyFile(ca, join(resources, "raw", "orderflow_rehearsal_ca.pem"))
        await writeFile(
          join(resources, "xml", "orderflow_rehearsal_network.xml"),
          `<network-security-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">127.0.0.1</domain>
    <trust-anchors><certificates src="@raw/orderflow_rehearsal_ca"/></trust-anchors>
  </domain-config>
</network-security-config>
`,
        )
        return mod
      },
    ],
  )
}
