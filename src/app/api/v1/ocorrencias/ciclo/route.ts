import { catalogVersion, CONTRACT_VERSION } from "@/contracts/common"
import { occurrenceLifecycleRead, occurrenceLifecycleRecord, occurrenceLifecycleWrite, trashPage } from "@/contracts/occurrence-lifecycle"
import { managementReceipt } from "@/contracts/occurrence-management"
import { operationalHostAllowed } from "@/lib/auth/operational-access"
import { getOperationalPrincipal } from "@/lib/auth/operational-server"
import { hasPermission } from "@/lib/auth/policy"
import { apiError } from "@/lib/db/http"
import { withOperationalDatabase } from "@/lib/db/local-occurrences"
import { hostedManualManagementEnabled, hostedOperationalMode } from "@/lib/db/pcdf-direct-mode"
import { JsonLimitExceeded, readBoundedJson } from "@/lib/http/read-json"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

async function authorize(request: Request, write: boolean) {
  const mode = hostedOperationalMode()
  const host = request.headers.get("host")
  if (!mode || !operationalHostAllowed(host) || host !== new URL(mode.origin).host
    || (write && request.headers.get("origin") !== mode.origin))
    return apiError("FORBIDDEN", "Gestão indisponível nesta origem.")
  const principal = await getOperationalPrincipal()
  if (!principal) return apiError("UNAUTHORIZED", "Sessão necessária.")
  if (principal.source !== "supabase" || !hasPermission(principal.role, "administrar")
    || !hostedManualManagementEnabled(principal.role))
    return apiError("FORBIDDEN", "Esta operação exige o perfil Administrador.")
  return principal
}

function success(data: unknown) {
  return Response.json({ success: true, data,
    meta: { contractVersion: CONTRACT_VERSION, catalogVersion, execution: { mode: "operacional", persisted: true } } },
  { headers: { "Cache-Control": "private, no-store", Vary: "Cookie, Host" } })
}

function failure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null
  if (code === "42501") return apiError("FORBIDDEN", "Operação não autorizada para esta sessão.")
  if (code === "P0002") return apiError("NOT_FOUND", "Ocorrência indisponível.")
  if (code === "40001" || code === "55P03" || code === "23505")
    return apiError("CONFLICT", "A ocorrência mudou. Atualize a consulta e tente novamente.")
  if (code === "P0027") return apiError("CONFLICT", "O prazo de restauração expirou.")
  if (typeof code === "string" && (code.startsWith("22") || code === "23514"))
    return apiError("VALIDATION_ERROR", "Confira os dados, o motivo, a posição e a Região Administrativa.")
  return apiError("SERVICE_UNAVAILABLE", "Serviço de gestão indisponível. Confira o estado do registro antes de repetir.")
}

export async function GET(request: Request) {
  const principal = await authorize(request, false)
  if (principal instanceof Response) return principal
  const params = new URL(request.url).searchParams
  const query = occurrenceLifecycleRead.safeParse(Object.fromEntries(params))
  if (!query.success || params.size !== new Set(params.keys()).size)
    return apiError("BAD_REQUEST", "Confira os filtros e o identificador.")
  try {
    const input = query.data
    const data = await withOperationalDatabase(principal, true, async client => {
      if (input.view === "registro") {
        const { rows: [row] } = await client.query("SELECT sentinela_lixeira.contexto($1,$2) AS data", [input.id, input.catalogo === "1"])
        return row?.data === null ? null : occurrenceLifecycleRecord.parse(row?.data)
      }
      const { rows: [row] } = await client.query("SELECT sentinela_lixeira.listar($1,$2,$3,$4) AS data",
        [input.pagina, input.busca ?? null, input.origem ?? null, input.prazo ?? null])
      return trashPage.parse(row?.data)
    })
    return data === null ? apiError("NOT_FOUND", "Ocorrência indisponível.") : success(data)
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: Request) {
  const principal = await authorize(request, true)
  if (principal instanceof Response) return principal
  if (new URL(request.url).search) return apiError("BAD_REQUEST", "Parâmetros de URL não aceitos.")
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return apiError("UNSUPPORTED_MEDIA_TYPE", "Envie os dados como JSON.")
  let body: unknown
  try { body = await readBoundedJson(request, 32768) } catch (error) {
    return error instanceof JsonLimitExceeded ? apiError("PAYLOAD_TOO_LARGE", "Dados excedem o limite.")
      : apiError("BAD_REQUEST", "JSON inválido.")
  }
  const command = occurrenceLifecycleWrite.safeParse(body)
  if (!command.success) return apiError("VALIDATION_ERROR", "Confira os campos e a confirmação da operação.")
  try {
    const receipt = await withOperationalDatabase(principal, false, async client => {
      const { rows: [row] } = await client.query("SELECT sentinela_lixeira.mutar($1) AS data", [command.data])
      return managementReceipt.parse(row?.data)
    }, true, 12000, "manual-management")
    return success(receipt)
  } catch (error) {
    return failure(error)
  }
}
