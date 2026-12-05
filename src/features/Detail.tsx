import { useIsFocused } from "@react-navigation/native"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import { z } from "zod"
import { type Action, detail, uuid } from "../../shared/contracts"
import { ApiError, accessDenied, accessFailure, request, scoped, sitePath } from "../data/client"
import { getLocal, type Pending, readPending, recover, saveLocal, sendOperation, siteScope } from "../data/device"
import { text } from "../shared/content"
import { Button, Card, Copy, ErrorNotice, Loading, Page, styles } from "../shared/ui"
import ActionForm from "./ActionForm"
import { newForm, workOperation } from "./action-fields"
import { OperationCard } from "./Recovery"
import { type Screen, type Staff, siteQueryKey } from "./types"
import { ActivityList, ReturnList } from "./WorkPages"

const pickDraft = z.object({
  lineId: uuid,
  product: z.string().max(80),
  units: z.string().max(5),
  source: z.enum(["manual", "camera"]),
  reason: z.string().max(240),
})
export default function Detail({ route, staff }: Screen<"Detail"> & { staff: Staff }) {
  const { siteId, workId } = route.params
  const valid = uuid.safeParse(workId).success && staff.sites.some((site) => site.id === siteId)
  const scope = siteScope(staff.login, siteId)
  const focused = useIsFocused()
  const [pending, setPending] = useState<Pending>()
  const [pendingReady, setPendingReady] = useState(false)
  const [action, setAction] = useState<Action>()
  const [form, setForm] = useState(newForm)
  const [notice, setNotice] = useState<"submitted" | "draftSaved" | "closedUncommitted">()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [checkingProjection, setCheckingProjection] = useState(false)
  const running = useRef(false)
  const client = useQueryClient()
  const query = useQuery({
    queryKey: siteQueryKey(staff, siteId, "detail", workId),
    enabled: valid && focused,
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) =>
      scoped(
        (error) => staff.onDenied(siteId, error),
        () => request(sitePath(siteId, `work/${workId}`), detail, { token: staff.login.token, signal }),
      ),
  })
  useEffect(() => {
    if (!valid || !focused) return
    let active = true
    setPendingReady(false)
    readPending(scope, workId)
      .then((value) => {
        if (active) {
          setPending(value)
          setPendingReady(true)
        }
      })
      .catch((error) => {
        if (active) setError(error)
      })
    return () => {
      active = false
    }
  }, [scope, workId, valid, focused])
  const denied = accessDenied(query.error) || accessFailure(query.error) === "work"
  const current = denied || checkingProjection ? undefined : query.data
  const live = !!query.data && !query.isError
  const allowDraft = !live && !denied && !!current?.allowedActions.includes("pick")
  async function confirmProjection() {
    const checked = await query.refetch()
    if (checked.isSuccess) setCheckingProjection(false)
  }
  const pageTarget = {
    staff,
    siteId,
    workId,
    reviewVisibility: () => {
      setCheckingProjection(true)
      void confirmProjection()
    },
  }
  function refreshDetail() {
    void client.invalidateQueries({ queryKey: siteQueryKey(staff, siteId, "detail-pages", workId) })
    return confirmProjection()
  }
  async function mutate(skipAction = false) {
    if (running.current || !pendingReady || denied || (!pending && (!action || !current || !live))) return
    if (pending && !skipAction) return
    running.current = true
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const options = { login: staff.login, siteId, item: workId }
      const result = pending ? await recover({ ...options, operationId: pending.key }) : undefined
      if (!pending && action && current)
        await sendOperation({ ...options, ...workOperation(action, current, form) })
      setPending(undefined)
      setAction(undefined)
      setNotice(result?.outcome === "closed_uncommitted" ? "closedUncommitted" : "submitted")
      void client.invalidateQueries({ queryKey: siteQueryKey(staff, siteId, "queue") })
      await refreshDetail()
    } catch (error) {
      staff.onDenied(siteId, error)
      setError(error)
      await readPending(scope, workId).then(setPending).catch(setError)
      void refreshDetail()
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function save() {
    const parsed = pickDraft.safeParse(form.draft)
    if (!parsed.success) {
      setError(new ApiError("INVALID_INPUT"))
      return
    }
    saveLocal(scope, `draft:${workId}`, parsed.data)
      .then(() => setNotice("draftSaved"))
      .catch(setError)
  }
  function restore() {
    getLocal(scope, `draft:${workId}`)
      .then((value) => {
        const result = pickDraft.safeParse(value)
        if (result.success) setForm((current) => ({ ...current, draft: result.data }))
      })
      .catch(setError)
  }
  if (!valid)
    return (
      <Page>
        <ErrorNotice error={new ApiError("WORK_UNAVAILABLE")} />
      </Page>
    )
  if (!current)
    return (
      <Page>
        {query.isPending || query.isFetching ? (
          <Loading />
        ) : (
          <>
            <ErrorNotice error={query.error ?? new ApiError("WORK_UNAVAILABLE", 404)} />
            <Button
              label={text("retry")}
              press={() => {
                void confirmProjection()
              }}
            />
          </>
        )}
      </Page>
    )
  const work = current.work
  const formAllowed =
    action && ((live && current.allowedActions.includes(action)) || (allowDraft && action === "pick"))
  return (
    <Page>
      <Copy kind="eyebrow">
        {text("manual")} · {text(work.status)}
      </Copy>
      <Copy kind="title">{work.reference}</Copy>
      <Copy kind="meta">
        {text("revision")} {work.revision} · {new Date(work.updatedAt).toLocaleString()}
      </Copy>
      <Copy kind="meta">{text("external")}</Copy>
      {!live && (
        <Card>
          <Copy>
            {text("stale")} · {new Date(query.dataUpdatedAt).toLocaleString()}
          </Copy>
          <ErrorNotice error={query.error} />
          <Button
            secondary
            label={text("refresh")}
            press={() => {
              void refreshDetail()
            }}
          />
        </Card>
      )}
      <ErrorNotice error={error} />
      {notice && (
        <View accessibilityLiveRegion="polite">
          <Copy>{text(notice)}</Copy>
        </View>
      )}
      {pending && current.lines && (
        <OperationCard pending={pending} busy={busy} resolve={() => void mutate(true)} />
      )}
      {pendingReady && !pending && (live || allowDraft) && (
        <View style={styles.row}>
          {current.allowedActions
            .filter((value) => live || value === "pick")
            .map((value) => (
              <Button
                key={value}
                secondary={action !== value}
                label={text(value)}
                press={() => {
                  setForm(
                    newForm(
                      current.lines?.find((line) => line.pickedUnits < line.approvedUnits)?.id ??
                        current.lines?.[0]?.id,
                    ),
                  )
                  setAction(value)
                }}
                disabled={busy}
              />
            ))}
        </View>
      )}
      {pendingReady && !pending && formAllowed && (
        <ActionForm
          key={action}
          action={action}
          details={current}
          target={pageTarget}
          form={form}
          setForm={setForm}
          submit={() => {
            void mutate()
          }}
          save={save}
          restore={restore}
          busy={busy || !live}
        />
      )}
      {current.lines && (
        <Card>
          <Copy kind="h2">{text("lines")}</Copy>
          {current.lines.map((line) => (
            <View key={line.id} style={{ gap: 4 }}>
              <Copy>
                {line.sku} · {line.pickedUnits}/{line.approvedUnits} EA
              </Copy>
              <Copy kind="meta">
                {text("bin")} {line.bin}
                {line.requiredUnits !== line.approvedUnits ? ` · ${line.requiredUnits} EA` : ""}
              </Copy>
            </View>
          ))}
        </Card>
      )}
      {current.lines && work.status === "handed_over" && <ReturnList target={pageTarget} lines={current.lines} />}
      <ActivityList target={pageTarget} />
    </Page>
  )
}
