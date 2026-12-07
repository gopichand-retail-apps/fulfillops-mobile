import type { Site } from "../../shared/contracts.ts"

export const siteQueryScope = (token: string, siteId: string) => ["site", token, siteId]
export const siteRoleKey = (site: Site) => [...site.roles].sort().join(",")
export const grantKey = (token: string) => ["grants", token]

export function currentSiteRole(sites: Site[] | undefined, siteId: string) {
  const site = sites?.find((entry) => entry.id === siteId)
  return site ? siteRoleKey(site) : undefined
}

export function matchesSiteResponse(
  current: { sites: Site[] } | undefined,
  renderedSites: Site[],
  siteId: string,
) {
  const role = currentSiteRole(current?.sites, siteId)
  return role !== undefined && role === currentSiteRole(renderedSites, siteId)
}
