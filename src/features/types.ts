import type { NativeStackScreenProps } from "@react-navigation/native-stack"
import type { Site } from "../../shared/contracts"
import type { Login } from "../data/device"

export type RouteMap = {
  Sites: undefined
  Queue: { siteId: string }
  Detail: { siteId: string; workId: string }
  Release: { siteId: string }
  Recovery: { siteId: string }
}
export type Screen<T extends keyof RouteMap> = NativeStackScreenProps<RouteMap, T>
export type Staff = { login: Login; sites: Site[]; onDenied: (siteId: string, error: unknown) => void }

export const siteQueryScope = (token: string, siteId: string) => ["site", token, siteId]
export const siteRoleKey = (site: Site) => [...site.roles].sort().join(",")
export function siteQueryKey(staff: Staff, siteId: string, ...key: string[]) {
  const site = staff.sites.find((entry) => entry.id === siteId)
  return [...siteQueryScope(staff.login.token, siteId), site ? siteRoleKey(site) : "", ...key]
}
