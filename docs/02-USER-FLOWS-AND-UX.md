# Warehouse journeys

## Release, claim, pick and handoff

1. The supervisor selects an authorized site, enters release authority and two or more validated line values, previews the record, and commits. Failed or duplicate release attempts show the affected record or field under current authorization.
2. A picker signs in, selects the site and filters available work. Claim confirmation uses the current revision. A concurrent loser receives current state, keeps queue position, and can select the next job.
3. The winning picker verifies one line at a time using camera or manual input. A wrong barcode, duplicate camera frame or excessive count leaves committed progress intact. When a shortage occurs, the picker records affected units and reason, then returns to the task.
4. The supervisor waits for stock or explicitly approves a reduced quantity. The packer verifies approved quantities and seals. A separate authorized operator confirms the physical handoff with method and a business-issued reference after observing the pickup.
5. Support opens the read-only history and reports the latest committed operation, time and available source. An expired link reauthorizes before displaying work.

## Interruption and recovery

- A local save is labeled as a draft. A server timeout after submission is labeled **Confirmation pending**. Open **Recover pending work** from the site queue to check the original receipt. The recovery action can retry the same payload and key for up to 24 hours. After the window ends, it checks server history and either returns the original receipt or records that the command was closed before commit.
- During a temporary outage, an authorized user can read eligible in-memory results with their timestamps and draft a pick observation. After a restart, reconnect to open work or a saved draft. Reconnect fetches the current grant, claim and revision before presenting a review. A denied response clears site views and actions and refreshes grants.
- Cancel before handoff requires a reason and a fresh revision. If the job already left the site, open return intake. A return can be received and inspected by an authorized operator and dispositioned by a supervisor. Until the inventory authority confirms an effect, the UI describes the units as held or awaiting the corresponding effect.
- Shared-device sign-out prompts before discarding a local draft. Unresolved operations remain in app-private storage for the original staff login and site. After signing in again, that account can recover them with a current site grant and command role.

[Screen wireframes](SCREEN-DESIGN-SPEC.md) · [Permission matrix](05-SECURITY-AND-PERMISSIONS.md)
