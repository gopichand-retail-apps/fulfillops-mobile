import { useIsFocused } from "@react-navigation/native"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { View } from "react-native"
import type { z } from "zod"
import { type Detail, historyPage, type ReturnStatus, type returnLine, returnPage } from "../../shared/contracts"
import { accessDenied, accessFailure, request, scoped, sitePath } from "../data/client"
import { message, text } from "../shared/content"
import { Button, Card, Copy, ErrorNotice, Loading, styles } from "../shared/ui"
import { type Staff, siteQueryKey } from "./types"

export type WorkPageTarget = { staff: Staff; siteId: string; workId: string; reviewVisibility: () => void }
type PageResponse<T> = { items: T[]; nextCursor?: string }
type Paging<T> = {
  kind: "history" | "returns"
  schema: z.ZodType<PageResponse<T>>
  enabled: boolean
  status?: ReturnStatus
}
export function useWorkPage<T>(
  { staff, siteId, workId, reviewVisibility }: WorkPageTarget,
  { kind, schema, enabled, status }: Paging<T>,
) {
  const focused = useIsFocused()
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useQuery({
    queryKey: siteQueryKey(staff, siteId, "detail-pages", workId, kind, status ?? "", cursor ?? ""),
    enabled: enabled && focused,
    queryFn: ({ signal }) => {
      const filters = new URLSearchParams({ limit: "10" })
      if (status) filters.set("status", status)
      if (cursor) filters.set("cursor", cursor)
      return scoped(
        (error) => {
          if (accessFailure(error) === "work") reviewVisibility()
          staff.onDenied(siteId, error)
        },
        () =>
          request(sitePath(siteId, `work/${workId}/${kind}?${filters}`), schema, {
            token: staff.login.token,
            signal,
          }),
      )
    },
  })
  const unavailable = accessDenied(query.error) || accessFailure(query.error) === "work"
  const page = unavailable ? undefined : query.data
  return {
    items: page?.items ?? [],
    next: page?.nextCursor,
    previous: cursors.length > 0,
    fetching: query.isFetching,
    loading: query.isPending && query.isFetching,
    error: query.error,
    fetched: !!page,
    updatedAt: query.dataUpdatedAt,
    goNext: () => {
      if (page?.nextCursor) setCursors([...cursors, page.nextCursor])
    },
    goPrevious: () => setCursors(cursors.slice(0, -1)),
    retry: () => void query.refetch(),
  }
}

type Controls = Pick<
  ReturnType<typeof useWorkPage>,
  | "next"
  | "previous"
  | "fetching"
  | "loading"
  | "error"
  | "goNext"
  | "goPrevious"
  | "retry"
  | "updatedAt"
  | "fetched"
>
export function PageControls({
  page,
  history = false,
  disabled = false,
}: {
  page: Controls
  history?: boolean
  disabled?: boolean
}) {
  return (
    <>
      {(page.previous || page.next) && (
        <View style={styles.row}>
          {page.previous && (
            <Button
              secondary
              label={text(history ? "newerActivity" : "previousReturns")}
              press={page.goPrevious}
              disabled={disabled || page.fetching}
            />
          )}
          {page.next && (
            <Button
              secondary
              label={text(history ? "olderActivity" : "nextReturns")}
              press={page.goNext}
              disabled={disabled || page.fetching || !!page.error}
            />
          )}
        </View>
      )}
      {page.loading && <Loading />}
      {!!page.error && (
        <>
          <ErrorNotice error={page.error} />
          {page.fetched && (
            <Copy kind="meta">
              {text("stale")} · {new Date(page.updatedAt).toLocaleString()}
            </Copy>
          )}
          <Button secondary label={text("retry")} disabled={disabled || page.fetching} press={page.retry} />
        </>
      )}
    </>
  )
}

export function returnLabel(row: z.infer<typeof returnLine>, lines: Detail["lines"]) {
  const sku = lines?.find((line) => line.id === row.lineId)?.sku
  return `${text("returnReference")} ${row.id}\n${text(row.status)} · ${sku ? `${sku} · ` : ""}${row.units} EA`
}

export function ReturnList({ target, lines }: { target: WorkPageTarget; lines: Detail["lines"] }) {
  const page = useWorkPage(target, { kind: "returns", schema: returnPage, enabled: true })
  return (
    <Card>
      <Copy kind="h2">{text("returns")}</Copy>
      <PageControls page={page} />
      {page.fetched && !page.items.length && <Copy kind="meta">{text("noReturns")}</Copy>}
      {page.items.map((row) => (
        <Copy key={row.id}>
          {returnLabel(row, lines)}
          {row.disposition ? ` · ${message(row.disposition)}` : ""}
        </Copy>
      ))}
    </Card>
  )
}

export function ActivityList({ target }: { target: WorkPageTarget }) {
  const page = useWorkPage(target, { kind: "history", schema: historyPage, enabled: true })
  return (
    <Card>
      <Copy kind="h2">{text("history")}</Copy>
      <PageControls page={page} history />
      {page.fetched && !page.items.length && <Copy kind="meta">{text("emptyHistory")}</Copy>}
      {page.items.map((event) => (
        <View key={event.eventId} style={{ gap: 4 }}>
          <Copy>{message(event.type)}</Copy>
          <Copy kind="meta">
            {text("revision")} {event.revision} · {new Date(event.at).toLocaleString()}
          </Copy>
          {event.reasonCode && <Copy kind="meta">{text(event.reasonCode)}</Copy>}
        </View>
      ))}
    </Card>
  )
}
