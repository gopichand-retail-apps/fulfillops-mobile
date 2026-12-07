# Federated staff login: design

Date: 2026-12-06 · Baseline: `feature/orderflow-exception-codes-and-operator-docs` at `6293eba` (origin/main has no newer commits) · Source brief: `reports/mobile-implementation/final/OrderFlow.md`

## Intent

Site staff sign in with Google, Microsoft, Apple or Facebook through Supabase Auth. The OrderFlow API and PostgreSQL stay authoritative for who the person is, which sites they hold and what role they have. The same person keeps the same staff ID, so existing claims, pending operations and receipts survive a change of sign-in method. Two presentation findings are fixed in the same change: the dated opening of `docs/03-ARCHITECTURE.md` and the README lead capture.

## Goals

- Federated sign-in on the Expo client and the TypeScript API, selectable separately from the loopback IT invitation flow.
- A federated release fails closed when issuer configuration is incomplete. No silent password or bootstrap fallback.
- An operator-only path links a verified issuer and subject to an existing staff ID. Email and display name never link or grant.
- Revoking a site clears an open queue and makes a pending replay reauthorize. A PostgreSQL read still shows one pick, one receipt and the original staff ID.
- Docs describe the actual start, readiness, callback and identity-linking steps. Chronology moves to release evidence.

## Non-goals and anti-goals

- No live provider, Supabase project, Neon database, store upload or signing work. Those need separate authorization. Live checks are documented as pending owner verification.
- No change to manual fulfillment's separation from inventory movement and refund authority.
- No schema change that rewrites existing records. No removal of the IT invitation flow.
- A local fixture pass is not evidence of live provider behavior and is reported that way.

## Constraints

- Incremental spend is $0. Everything runs on loopback with synthetic data.
- DSNs, provider secrets, service-role keys and operator credentials stay server-side. The mobile build carries only its callback, public issuer URL and publishable key.
- Migrations are additive and versioned. The API deploys before the newer client.
- Other apps, shared instructions and shared migrations are read-only. Nothing is pushed or published.

## Approaches considered

1. **Verify the issuer token on every request, bound to a session row (chosen).** The bearer is the Supabase access token. The API checks signature, issuer, audience and expiry per request, resolves issuer and subject through a new `identity_link` table, and upserts a `staff_session` row keyed by the issuer session. Grant locking, queue scoping and replay keep working unchanged. Issuer-side disablement takes effect within the token lifetime. This matches the existing requirement in `docs/03-ARCHITECTURE.md` §17.
2. **Exchange the token once for a 12-hour OrderFlow session.** Smaller, but an issuer-side ban lags up to 12 hours and per-route verification is not met.
3. **Rewrite authorization around stateless claims.** Cleanest in the abstract, but it touches the claim-race locking path that already has real-engine proof. Rejected as risk without benefit.

Client sub-choice: system browser with PKCE through `expo-web-browser` (needs one native rebuild on the task-owned emulator) over a plain `Linking.openURL`, which cannot detect cancellation.

## Decisions (builder's calls, open to correction)

- **Link table.** `identity_link(issuer, subject, person_id)` with a primary key on issuer and subject, one link per person per issuer, `linked_at`. Written only by the operator owner role. Migration 005, schema version 5.
- **Session shadow row.** Digest of issuer plus the token's session claim. Expiry follows token expiry. Sign-out deletes it. The existing revoke path already deletes a person's sessions.
- **Login ID continuity.** The federated sign-in response returns the person's existing login ID, so the phone's secure-store and SQLite scope keys do not change.
- **Configuration.** `ORDERFLOW_AUTH_MODE` is `it` or `federated`. In `federated`, the API requires issuer URL, audience and key-set URL, and rejects `/v1/sessions` and `/v1/invitation-redemptions`. The app profile requires its public issuer, publishable key and callback. Any missing value disables federated start-up rather than enabling a weaker path.
- **Closed sign-up.** The setup guide requires sign-ups disabled at the issuer. The API never creates a person from a token. An unknown subject gets 401 with no side effect.
- **Operator commands.** `provision-issuer-user` (service role, operator env only) and `link-identity <site> <login> <issuer> <subject>`. A duplicate link or a second subject for the same person on the issuer is refused.
- **Provider buttons.** Shown only when listed in the public configuration.
- **Test fixture.** A local HTTP issuer serves a key set, authorize, token and refresh endpoints. Tests cover callback, cancellation, expiry and refresh, unknown subject, duplicate link, revocation, rollback of migration 005 and an unchanged historical actor ID.

## Left to the builder

File layout inside `server/identity/` and `src/features/`, exact error codes within the existing `Failure` style, screen copy, and the choice of token-verification library or `node:crypto` JWKS handling, provided no new paid or hosted dependency is introduced.

## Verification

Typecheck, `npm.cmd test` against the isolated test database, the coverage gate, and focused callback, enrollment and revocation tests with explicit expected values and independent SQL reads. An installed release-profile run against a local HTTPS test service on the OrderFlow emulator where possible. Local, installed-device, hosted and Play-track evidence are reported separately in `docs/RELEASE-EVIDENCE.md`.
