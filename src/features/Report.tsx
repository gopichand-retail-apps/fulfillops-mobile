import { useQuery } from "@tanstack/react-query"
import { report, shortageReason } from "../../shared/contracts"
import { accessDenied, request, scoped, sitePath } from "../data/client"
import { text } from "../shared/content"
import { Card, Copy, ErrorNotice, Loading } from "../shared/ui"
import { type Staff, siteQueryKey } from "./types"

export default function Report({ staff, siteId }: { staff: Staff; siteId: string }) {
  const result = useQuery({
    queryKey: siteQueryKey(staff, siteId, "report"),
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) =>
      scoped(
        (error) => staff.onDenied(siteId, error),
        () => request(sitePath(siteId, "report"), report, { token: staff.login.token, signal }),
      ),
  })
  const data = result.data
  if (!data || accessDenied(result.error))
    return <Card>{result.isPending ? <Loading /> : <ErrorNotice error={result.error} />}</Card>
  const date = (value: string) => new Date(value).toLocaleString(undefined, { timeZone: data.timeZone })
  const rows = [
    ["oldestReleased", data.oldestReleasedAt ? date(data.oldestReleasedAt) : text("notAvailable")],
    ["reportPicked", data.pickedUnits],
    ["reportShort", data.shortageUnits],
    ["reportHandoff", data.averageHandoffMinutes ?? text("notAvailable")],
    ["reportReturn", data.unresolvedReturnUnits],
  ] as const
  return (
    <Card>
      <Copy kind="h2">{text("report")}</Copy>
      <Copy kind="meta">{`${date(data.from)} → ${date(data.asOf)} · ${data.timeZone}`}</Copy>
      {result.isError && (
        <Copy kind="meta">
          {text("stale")} · {date(data.asOf)}
        </Copy>
      )}
      <ErrorNotice error={result.error} />
      {rows.map(([key, value]) => (
        <Copy key={key}>{`${text(key)} · ${value}`}</Copy>
      ))}
      {shortageReason.options.map((code) => {
        const units = data.shortageByReason[code]
        return units ? (
          <Copy key={code} kind="meta">{`${text("reportShort")} · ${text(code)} · ${units}`}</Copy>
        ) : null
      })}
    </Card>
  )
}
