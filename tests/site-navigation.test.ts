import assert from "node:assert/strict"
import { test } from "node:test"
import { QueryClient } from "@tanstack/react-query"
import type { Site } from "../shared/contracts.ts"
import { ApiError, accessDenied, accessFailure } from "../src/data/access.ts"
import { grantKey, matchesSiteResponse, siteQueryScope, siteRoleKey } from "../src/data/site-access.ts"

test("item and action failures preserve authorized site navigation while site and session denials remain scoped", () => {
  const site: Site = { id: "dock", name: "Dock", timeZone: "America/Chicago", roles: ["picker"] }
  const role = siteRoleKey(site)
  const client = new QueryClient()
  const missing = [...siteQueryScope("session", site.id), role, "detail", "missing"]
  const valid = [...siteQueryScope("session", site.id), role, "detail", "valid"]
  client.setQueryData(valid, { id: "valid" })
  for (const error of [
    new ApiError("WORK_UNAVAILABLE", 404),
    new ApiError("LINE_UNAVAILABLE", 404),
    new ApiError("CLAIM_NOT_OWNED", 403),
    new ApiError("SERVICE_UNAVAILABLE", 503),
  ]) {
    assert.equal(accessDenied(error), false)
    assert.deepEqual(client.getQueryData(valid), { id: "valid" })
    assert.equal(client.getQueryData(missing), undefined)
  }
  assert.equal(accessFailure(new ApiError("FORBIDDEN", 403)), "grant")
  assert.equal(accessFailure(new ApiError("SCOPE_UNAVAILABLE", 404)), "site")
  assert.equal(accessFailure(new ApiError("UNAUTHENTICATED", 401)), "session")
  client.clear()
})

test("an old session or role response cannot change the active site's grant", async () => {
  const site: Site = { id: "dock", name: "Dock", timeZone: "America/Chicago", roles: ["supervisor", "picker"] }
  const initial = { sites: [site] }
  const support: Site = { ...site, roles: ["support"] }
  const oldSession = new QueryClient()
  oldSession.setQueryData(grantKey("old"), initial)
  const nextSession = new QueryClient()
  nextSession.setQueryData(grantKey("next"), { sites: [support] })
  const pending = Promise.withResolvers<unknown>()
  const old = oldSession
    .fetchQuery({
      queryKey: [...siteQueryScope("old", site.id), siteRoleKey(site), "detail", "prior"],
      queryFn: () => pending.promise,
    })
    .catch(() => undefined)
  oldSession.clear()
  pending.resolve({ privateLines: ["old account"] })
  await old
  assert.equal(matchesSiteResponse(oldSession.getQueryData(grantKey("old")), initial.sites, site.id), false)
  assert.equal(matchesSiteResponse(nextSession.getQueryData(grantKey("next")), initial.sites, site.id), false)
  assert.equal(matchesSiteResponse(nextSession.getQueryData(grantKey("next")), [support], site.id), true)
  assert.equal(nextSession.getQueriesData({ queryKey: siteQueryScope("next", site.id) }).length, 0)
  nextSession.clear()
})
