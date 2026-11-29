import { z } from "zod"
import { coordinateSchema, countSchema, dateSchema } from "@/contracts/common"
import { storedManualCrimeDetails } from "@/contracts/manual-occurrences"

export const occurrenceLifecyclePath = "/api/v1/ocorrencias/ciclo"
const id = z.uuid()
const origem = z.enum(["PCDF", "SENTINELA_MANUAL"])
const versao = z.string().regex(/^[1-9]\d{0,17}$/)
const reason = z.string().trim().min(1).max(500)
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/)
const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable()
const crime = z.strictObject({ naturezaId: id, crimeTentado: z.boolean().nullable() })
const crimes = z.array(crime).min(1).max(40).refine(items => new Set(items.map(item => item.naturezaId)).size === items.length)

const fields = z.strictObject({
  data: dateSchema.nullable(), horario: time.nullable(), local: nullableText(400),
  raId: id.nullable(), coordenadas: coordinateSchema.nullable(),
  unidadeApuracao: nullableText(160), flagrante: z.boolean().nullable(),
  bairroOuSetor: nullableText(100), cep: z.string().regex(/^\d{8}$/).nullable(),
  numero: nullableText(24), complemento: nullableText(120), referencia: nullableText(240),
  dadosCrime: storedManualCrimeDetails,
})

export const occurrenceChanges = fields.partial().extend({ naturezas: crimes.optional() })
  .refine(fields => Object.keys(fields).length > 0)

const target = { id, versao }
export const occurrenceLifecycleWrite = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.literal("editar"), ...target, motivo: reason, dados: occurrenceChanges }),
  z.strictObject({ acao: z.literal("excluir"), ...target, motivo: reason, confirmado: z.literal(true) }),
  z.strictObject({ acao: z.literal("restaurar"), ...target, ciclo: id }),
])
export const occurrenceLifecycleRead = z.union([
  z.strictObject({ view: z.literal("registro"), id, catalogo: z.literal("1").optional() }),
  z.strictObject({ view: z.literal("lixeira"), pagina: z.coerce.number().int().min(1).max(1000000).default(1),
    busca: z.string().trim().min(1).max(200).optional(), origem: origem.optional(),
    prazo: z.enum(["proximas", "vencidas"]).optional() }),
])

const dateTime = z.iso.datetime({ offset: true })
const retention = z.strictObject({
  ciclo: id, excluidaEm: dateTime, expiraEm: dateTime, administrador: z.string(),
  motivo: z.string(), diasRestantes: z.number().int().nonnegative(), proxima: z.boolean(), podeRestaurar: z.boolean(),
})
const record = z.strictObject({ id, versao, identificacao: z.string(), origem, naturezas: z.array(z.string()) })
export const trashPage = z.strictObject({
  itens: z.array(record.extend(retention.shape)), total: countSchema,
  pagina: z.number().int().positive(), naLixeira: countSchema, proximas: countSchema,
})
export const occurrenceLifecycleRecord = record.extend({
  dados: fields, situacao: z.string(), lixeira: retention.nullable(),
  vinculos: z.array(crime.extend({ descricao: z.string() })),
  catalogo: z.strictObject({ naturezas: z.array(z.strictObject({ id, descricao: z.string() })),
    regioes: z.array(z.strictObject({ id, nome: z.string() })) }).nullable(),
})

export type OccurrenceLifecycleWrite = z.infer<typeof occurrenceLifecycleWrite>
export type OccurrenceLifecycleRecord = z.infer<typeof occurrenceLifecycleRecord>
export type TrashPage = z.infer<typeof trashPage>
