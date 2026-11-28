import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import type { Reconciliation } from "../../shared/contracts"
import { listPending, type Pending, recover, replayUntil } from "../data/device"
import { text } from "../shared/content"
import { Button, Card, Copy, ErrorNotice, Loading, Page } from "../shared/ui"
import { type Screen, type Staff, siteQueryKey, siteQueryScope } from "./types"

export function OperationCard({
  pending,
  busy,
  resolve,
}: {
  pending: Pick<Pending, "key" | "createdAt">
  busy: boolean
  resolve: () => void
}) {
  const expired = Date.now() >= replayUntil(pending)
  return (
    <Card>
      <Copy kind="h2">{text(expired ? "expiredPending" : "pending")}</Copy>
      <Copy>{text(expired ? "expiredPendingHelp" : "pendingHelp")}</Copy>
      <Copy kind="meta">
        {new Date(pending.createdAt).toLocaleString()} · {pending.key}
      </Copy>
      <Button label={text("reconcile")} disabled={busy} press={resolve} />
    </Card>
  )
}

export default function Recovery({ route, staff }: Screen<"Recovery"> & { staff: Staff }) {
  const { siteId } = route.params
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [error, setError] = useState<unknown>()
  const [outcome, setOutcome] = useState<Reconciliation>()
  const entries = useQuery({
    queryKey: siteQueryKey(staff, siteId, "pending-operations"),
    queryFn: () => listPending(staff.login, siteId),
    staleTime: 0,
    gcTime: 0,
  })

  async function resolve(item: string, operationId: string) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(undefined)
    setOutcome(undefined)
    try {
      setOutcome(await recover({ login: staff.login, siteId, item, operationId }))
      await entries.refetch()
      void client.invalidateQueries({
        queryKey: siteQueryScope(staff.login.token, siteId),
        refetchType: "inactive",
      })
    } catch (error) {
      staff.onDenied(siteId, error)
      setError(error)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <Page>
      <Copy kind="title">{text("recovery")}</Copy>
      <ErrorNotice error={error ?? entries.error} />
      {outcome && (
        <Card>
          <Copy>{text(outcome.outcome === "committed" ? "originalReceipt" : "closedUncommitted")}</Copy>
          {outcome.outcome === "committed" ? (
            <Copy kind="meta">
              {text("revision")} {outcome.receipt.revision} ·{" "}
              {new Date(outcome.receipt.committedAt).toLocaleString()}
              {"\n"}
              {outcome.receipt.operationId}
            </Copy>
          ) : (
            <Copy kind="meta">
              {new Date(outcome.closedAt).toLocaleString()} · {outcome.operationId}
            </Copy>
          )}
        </Card>
      )}
      {entries.isPending && <Loading />}
      {entries.data?.length === 0 && <Copy>{text("noPending")}</Copy>}
      {entries.data?.map(({ item, pending }) => (
        <OperationCard
          key={pending.key}
          pending={pending}
          busy={busy}
          resolve={() => void resolve(item, pending.key)}
        />
      ))}
    </Page>
  )
}
