import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pcdfV2Headers } from "../src/data/pcdfV2.ts"

const fieldNames = [
  "ano_registro", "unidade_registro", "numero_registro", "ocorrencia_chave", "ano_fato",
  "data_inicio_fato_original", "data", "horario", "natureza_original", "natureza_padronizada_pcdf",
  "crime_tentado", "natureza_sentinela_codigo", "classificacao_status", "versao_mapeamento",
  "cidade_endereco_original", "ra_original", "area_endereco_original", "quadra_endereco_original",
  "ra_codigo", "local", "latitude_geo_original", "longitude_geo_original", "latitude_utm_original",
  "longitude_utm_original", "latitude", "longitude", "coordenada_status", "flagrante", "unidade_apuracao",
  "fonte", "linha_origem_id", "linha_xml", "aba_origem", "versao_tratamento",
]
const uid = number => "a1000000-0000-4000-8000-" + String(number).padStart(12, "0")
const lot = uid(801)
const execution = uid(802)
const row = ordinal => ({
  id: uid(ordinal), origem_id: uid(700 + ordinal), identificacao: "2024 / UNIDADE TESTE / " + String(ordinal).padStart(5, "0"),
  data: "2024-02-23", hora: "16:00", natureza: "Natureza sintética", padronizada: "Classificação de teste",
  ra: "RA de teste", local: "LOCAL SINTÉTICO", situacao: ordinal === 27 ? "recebida" : "bloqueada",
  lote: lot, arquivo: "pcdf_naturezas_teste.csv", competencia: "2024-02", execucao: execution,
  ordinal, pendencias: ordinal === 27 ? 0 : 3,
})
const detail = ordinal => ({
  origemId: uid(700 + ordinal), stagingId: uid(ordinal), lote: lot, execucao: execution,
  arquivo: "pcdf_naturezas_teste.csv", competencia: "2024-02", ordinal, situacao: row(ordinal).situacao,
  campos: Object.fromEntries((ordinal === 27 ? pcdfV2Headers : fieldNames).map(field => [field, ({
    ano_registro: "2024", unidade_registro: "UNIDADE TESTE", numero_registro: String(ordinal).padStart(5, "0"),
    ocorrencia_chave: JSON.stringify(["TESTE", "2024", "UNIDADE TESTE", String(ordinal).padStart(5, "0")]),
    ano_fato: "2024", data_inicio_fato_original: "23/02/2024 16:00:00", data: "2024-02-23", horario: "16:00:00",
    natureza_original: "Natureza sintética", natureza_padronizada_pcdf: "Classificação de teste",
    ra_original: "RA de teste", local: "  LOCAL SINTÉTICO  ", coordenada_status: "em_revisao",
    linha_origem_id: "ORIGEM-DE-TESTE", linha_xml: "0001", aba_origem: "NATUREZAS", versao_tratamento: "v1-teste",
  })[field] ?? ""])),
  pendencias: ordinal === 27 ? [] : [
    { campo: "coordenada_status", regra: "estado", motivo: "estado_recebido_inválido", prioridade: "media", situacao: "aberta" },
    { campo: "natureza_sentinela_codigo", regra: "mapeamento", motivo: "mapeamento_a_homologar", prioridade: "media", situacao: "aberta" },
    { campo: "ra_codigo", regra: "referencia", motivo: "RA_a_homologar", prioridade: "baixa", situacao: "em_analise" },
  ],
})

export async function checkImportedOccurrenceDetails({ browser, origin, cookie, output, path = "/ocorrencias" }) {
  const catalog = JSON.parse(await readFile(new URL("../docs/contratos/catalogos-v0.1.0.json", import.meta.url), "utf8"))
  const meta = { contractVersion: "0.1.0", catalogVersion: catalog.versao, execution: { mode: "operacional", persisted: false } }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" })
  const errors = []
  const queries = []
  const checkedWidths = []
  let detailReads = 0
  if (cookie) {
    const [name, value] = cookie.split("=")
    await context.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: "Strict" }])
  }
  await context.route("**/*", async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || route.request().method() !== "GET") return route.abort()
    if (!url.pathname.startsWith("/api/")) return route.continue()
    if (url.pathname !== "/api/v1/ocorrencias/consulta") return route.abort()
    const query = url.searchParams
    const view = query.get("view")
    let data
    if (view === "resumo") {
      data = { canImport: true, recebidas: 51, consolidadas: 0, pendencias: 150, competencias: ["2024-02"],
        rasImportadas: ["RA de teste"], naturezasImportadas: ["Natureza sintética"], rasConsolidadas: [], naturezasConsolidadas: [] }
    } else if (view === "importados") {
      queries.push(Object.fromEntries(query))
      const pagina = Number(query.get("pagina"))
      data = { pagina, total: 51, itens: Array.from({ length: pagina === 3 ? 1 : 25 }, (_, i) => row((pagina - 1) * 25 + i + 1)) }
    } else if (view === "detalhe") {
      detailReads++
      const ordinal = Number(query.get("id")?.slice(-12))
      assert(ordinal > 0 && ordinal <= 51)
      data = detail(ordinal)
    } else {
      data = { pagina: 1, total: 0, itens: [] }
    }
    return route.fulfill({ json: { success: true, data, meta } })
  })
  try {
    await mkdir(output, { recursive: true })
    const page = await context.newPage()
    page.setDefaultTimeout(35000)
    page.on("pageerror", error => errors.push(error.name))
    await page.goto(origin + path, { waitUntil: "domcontentloaded" })
    const imports = page.locator("#consulta-importados")
    const table = imports.getByRole("region", { name: "Tabela · Registros importados" })
    const search = imports.getByLabel("Buscar por identificação")
    await search.fill("UNIDADE TESTE")
    await imports.getByRole("button", { name: "Aplicar filtros" }).click()
    await table.getByRole("button", { name: "Identificação" }).click()
    await imports.getByRole("button", { name: "Próxima" }).click()
    const pager = imports.getByText("Página 2 de 3", { exact: true })
    await pager.waitFor()
    const opener = table.getByRole("button", { name: "Ver detalhes · registro 26", exact: true })
    const tabStyle = button => button.evaluate(element => {
      const style = getComputedStyle(element)
      return [style.color, style.borderBottomColor, style.borderBottomWidth]
    })
    const activeStyle = await tabStyle(page.getByRole("button", { name: "Registros importados", exact: true }))
    await opener.focus()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: "Detalhes da associação importada" })
    const close = dialog.getByRole("button", { name: "Fechar detalhes" })
    const tablist = dialog.getByRole("tablist", { name: "Detalhes da associação" })
    const tab = name => tablist.getByRole("tab", { name, exact: true })
    const panel = dialog.getByRole("tabpanel")
    const names = ["Proveniência", "Identificação policial", "Natureza e local", "Datas e horários", "Demais campos"]
    const show = async name => {
      await tab(name).click()
      assert.equal(await tab(name).getAttribute("aria-selected"), "true")
      await panel.waitFor()
      assert.equal(await panel.count(), 1)
    }
    const checkFields = async ordinal => {
      const actual = []
      for (const name of names) {
        await show(name)
        actual.push(...await panel.locator("dl > div").evaluateAll(cards => cards.flatMap(card => {
          const label = card.querySelector("dt").textContent
          const key = label.match(/ \((\w+)\)$/)?.[1]
          return key ? [[key, card.querySelector("dd").textContent]] : []
        })))
      }
      const expected = Object.entries(detail(ordinal).campos).map(([key, value]) => [key, value || "Vazio"])
      assert.deepEqual(actual.sort(), expected.sort())
    }
    await tab("Pendências (3)").waitFor()
    const readsOnOpen = detailReads
    assert.equal(await tab("Pendências (3)").getAttribute("aria-selected"), "true")
    assert.deepEqual(await tabStyle(tab("Pendências (3)")), activeStyle)
    assert.deepEqual(await tablist.getByRole("tab").allTextContents(), ["Pendências (3)", ...names])
    assert.equal(await close.evaluate(element => element === document.activeElement), true)
    assert.match(await dialog.getAttribute("aria-describedby"), /\S/)
    const summary = dialog.locator('dl[aria-label="Resumo da associação"]')
    for (const text of [row(26).identificacao, "fevereiro de 2024", "Bloqueada"]) {
      await summary.getByText(text, { exact: true }).waitFor()
    }
    assert.equal(await summary.locator("dt").count(), 3)
    assert.equal(await dialog.getByText(lot, { exact: true }).count(), 0)
    assert.equal(await panel.getByRole("listitem").count(), 3)
    await panel.getByText("Aberta · Prioridade média", { exact: true }).first().waitFor()
    await panel.getByText("mapeamento a homologar", { exact: true }).waitFor()
    await tab("Pendências (3)").press("ArrowRight")
    assert.equal(await tab("Proveniência").getAttribute("aria-selected"), "true")
    assert.equal(await tab("Proveniência").evaluate(element => element === document.activeElement), true)
    for (const text of [detail(26).arquivo, detail(26).origemId, detail(26).stagingId, lot, execution]) {
      await panel.getByText(text, { exact: true }).waitFor()
    }
    await tab("Proveniência").press("End")
    assert.equal(await tab("Demais campos").getAttribute("aria-selected"), "true")
    await tab("Demais campos").press("Home")
    assert.equal(await tab("Pendências (3)").getAttribute("aria-selected"), "true")
    const capture = name => page.screenshot({ path: join(output, name + ".png"), animations: "disabled",
      style: "nextjs-portal { display: none !important; }" })
    await capture("modal-desktop")

    const geometry = () => dialog.evaluate(element => {
      const rect = element.getBoundingClientRect()
      const overlay = document.querySelector(".dialog-overlay")
      const tabs = element.querySelector('[role="tablist"]')
      const summary = element.querySelector('dl[aria-label="Resumo da associação"]').getBoundingClientRect()
      const panel = element.querySelector('[role="tabpanel"]:not([hidden])').getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, vw: innerWidth, vh: innerHeight,
        overlay: getComputedStyle(overlay).backgroundColor, aligned: summary.x === panel.x && summary.width === panel.width,
        tabsBelowSummary: tabs.getBoundingClientRect().y >= summary.bottom, tabsOverflow: tabs.scrollWidth > tabs.clientWidth,
        pageWidth: document.documentElement.scrollWidth }
    })
    for (const width of [1920, 1440, 1366, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const box = await geometry()
      assert(Math.abs(box.x + box.width / 2 - width / 2) < 2)
      assert(Math.abs(box.y + box.height / 2 - box.vh / 2) < 2)
      assert(box.width <= Math.min(1201, width) && box.height <= box.vh * 0.90 + 1)
      assert(box.aligned && box.tabsBelowSummary)
      if (width === 390) assert(box.tabsOverflow)
      if (width === 1440) assert(!box.tabsOverflow)
      assert(box.pageWidth <= width)
      assert.match(box.overlay, /^rgba\(0, 0, 0, 0\.[5-9]/)
      const closeBox = await close.boundingBox()
      assert(closeBox && closeBox.y >= 0 && closeBox.y + closeBox.height <= box.vh)
      checkedWidths.push(width)
      if (width === 768 || width === 390) await capture(width === 768 ? "modal-tablet" : "modal-mobile")
    }
    await show("Demais campos")
    assert(await tablist.evaluate(element => element.scrollLeft > 0))
    await show("Natureza e local")
    const body = dialog.locator("[aria-busy]").first()
    assert(await body.evaluate(element => {
      element.scrollTop = element.scrollHeight
      return element.scrollTop > 0
    }))
    const closeAfterScroll = await close.boundingBox()
    assert(closeAfterScroll && closeAfterScroll.y >= 0 && closeAfterScroll.y + closeAfterScroll.height <= 900)
    await body.evaluate(element => { element.scrollTop = 0 })
    await page.setViewportSize({ width: 1920, height: 1200 })
    await checkFields(26)
    assert.equal(detailReads, readsOnOpen)
    await show("Natureza e local")
    await panel.getByText("Natureza padronizada pela PCDF (natureza_padronizada_pcdf)", { exact: true }).waitFor()
    await panel.getByText("Latitude geográfica original (latitude_geo_original)", { exact: true }).waitFor()
    await show("Demais campos")
    await close.focus()
    await capture("modal-demais-campos")
    await page.keyboard.press("Shift+Tab")
    assert(await dialog.evaluate(element => element.contains(document.activeElement)))
    await page.keyboard.press("Tab")
    assert.equal(await close.evaluate(element => element === document.activeElement), true)
    assert.equal(await dialog.locator("details").count(), 0)
    await close.click()
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await opener.evaluate(element => element === document.activeElement), true)
    await pager.waitFor()
    assert.equal(await search.inputValue(), "UNIDADE TESTE")
    assert.equal(queries.at(-1).pagina, "2")
    assert.equal(queries.at(-1).ordenar, "identificacao")
    assert.equal(queries.at(-1).identificacao, "UNIDADE TESTE")
    await page.getByRole("button", { name: "Ativar tema claro" }).click()
    const second = table.getByRole("button", { name: "Ver detalhes · registro 27", exact: true })
    await second.click()
    await dialog.getByText(row(27).identificacao, { exact: true }).waitFor()
    await dialog.getByText("Nenhuma pendência registrada para esta linha.").waitFor()
    assert.equal(await tab("Pendências (0)").getAttribute("aria-selected"), "true")
    assert.equal(await dialog.getByText(row(26).identificacao, { exact: true }).count(), 0)
    assert.equal(await page.locator("html").getAttribute("data-theme"), "claro")
    await close.focus()
    await capture("modal-tema-claro")
    await checkFields(27)
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    assert.equal(await second.evaluate(element => element === document.activeElement), true)
    assert.deepEqual(errors, [])
    await writeFile(join(output, "resultado.json"), JSON.stringify({ result: "APROVADO", widths: checkedWidths,
      fields: [pcdfV2Headers.length, fieldNames.length], source: "Respostas de teste exclusivamente sintéticas", errors }, null, 2))
  } finally {
    await context.close()
  }
}
