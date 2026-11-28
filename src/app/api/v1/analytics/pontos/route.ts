import { createHash } from "node:crypto"
import { encodeMapPoints, MAP_POINTS_TYPE, type MapPointRow } from "@/contracts/map-point-list"
import { getOperationalPrincipal } from "@/lib/auth/operational-server"
import { withAnalyticsAccess } from "@/lib/db/analytics-http"
import { allMapPointsSql } from "@/lib/db/analytics-query"
import { DatabaseUnavailable } from "@/lib/db/config"
import { isolatedPcdfMode } from "@/lib/db/isolated-write-mode"
import { occurrenceReadMode, withOperationalDatabase } from "@/lib/db/local-occurrences"
import { directDatabasePort, hostedOperationalMode } from "@/lib/db/pcdf-direct-mode"
import { pcdfWorkspace } from "@/lib/db/pcdf-workspace"
import { readLocal } from "@/lib/db/persistent-read"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function GET(request: Request) {
  if (isolatedPcdfMode()) return pcdfWorkspace(request, "analytics")
  return withAnalyticsAccess(request, getOperationalPrincipal, async (principal, filters) => {
    const mode = occurrenceReadMode()
    const hosted = hostedOperationalMode()
    const queryStart = performance.now()
    const points = mode || hosted
      ? await withOperationalDatabase(principal, true, async client => {
        const { rows: [access] } = await client.query<{ allowed: boolean }>(`SELECT coalesce(has_table_privilege(
          to_regclass('sentinela_ocorrencias_analytics.pontos_confirmados'),'SELECT'),false) AS allowed`)
        if (!access.allowed && (hosted || mode?.port === directDatabasePort)) return []
        return (await client.query<MapPointRow>(allMapPointsSql(filters, "integrated", access.allowed))).rows
      }, false, 25000)
      : await readLocal(principal, async client => {
        if (filters.scope === "pcdf") throw new DatabaseUnavailable()
        return (await client.query<MapPointRow>(allMapPointsSql(filters))).rows
      })
    request.signal.throwIfAborted()
    const queryTime = performance.now() - queryStart
    const bytes = encodeMapPoints(points)
    const etag = `W/"${createHash("sha256").update(bytes).digest("base64url")}"`
    const headers = new Headers({ "Cache-Control": "private, no-store", Vary: "Cookie, Host, Accept-Encoding", ETag: etag,
      "Server-Timing": `points_db;dur=${queryTime.toFixed(1)}, points_encoding;dur=${(performance.now() - queryStart - queryTime).toFixed(1)}` })
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers })
    headers.set("Content-Type", MAP_POINTS_TYPE)
    // Stream bounded chunks without Content-Length. At scale the full set can exceed Vercel's buffered response limit.
    let offset = 0
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (request.signal.aborted || offset === bytes.length) { controller.close(); return }
        const chunk = bytes.subarray(offset, offset + 65536)
        offset += chunk.length
        controller.enqueue(chunk)
      },
    })
    const gzip = request.headers.get("accept-encoding")?.split(",").some(item =>
      /^gzip(?:;\s*q=(?:1(?:\.0+)?|0\.\d*[1-9]\d*))?$/i.test(item.trim()))
    if (gzip) headers.set("Content-Encoding", "gzip")
    return new Response(gzip ? stream.pipeThrough(new CompressionStream("gzip")) : stream, { headers })
  })
}
