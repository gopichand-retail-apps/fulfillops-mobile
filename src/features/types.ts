import type { NativeStackScreenProps } from "@react-navigation/native-stack"
import type { Site } from "../../shared/contracts"
import type { Login } from "../data/device"
import { currentSiteRole, siteQueryScope } from "../data/site-access"

export type RouteMap = {
  Sites: undefined
  Queue: { siteId: string }
  Detail: { siteId: string; workId: string }
  Release: { siteId: string }
  Recovery: { siteId: string }
}
export type Screen<T extends keyof RouteMap> = NativeStackScreenProps<RouteMap, T>
export type Staff = { login: Login; sites: Site[]; onDenied: (siteId: string, error: unknown) => void }

export { siteQueryScope } from "../data/site-access"
export function siteQueryKey(staff: Staff, siteId: string, ...key: string[]) {
  return [...siteQueryScope(staff.login.token, siteId), currentSiteRole(staff.sites, siteId) ?? "", ...key]
}
