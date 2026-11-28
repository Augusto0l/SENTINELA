import assert from "node:assert/strict"
import { chromium } from "playwright-core"

const base = new URL(process.env.SENTINELA_TEST_URL ?? "http://127.0.0.1:3394")
assert.equal(base.hostname, "127.0.0.1", "Execute contra a demonstração isolada em loopback.")
const browser = await chromium.launch({ channel: "msedge", headless: true })
const results = []
let contextLossChecked = false
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({
      viewport, locale: "pt-BR", isMobile: viewport.width < 500, hasTouch: viewport.width < 500,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(90000)
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    // Qualifica camadas e layout independentemente dos provedores de tiles.
    await context.route(/^https:\/\//, route => route.abort())
    assert.equal((await page.goto(new URL("/mapa-criminal", base).href, { waitUntil: "domcontentloaded", timeout: 180000 })).status(), 200)
    await page.getByTestId("crime-heatmap").waitFor()
    assert.equal(await page.locator("#crime-map-title").textContent(), "Mapa Criminal")
    assert(await page.getByRole("form", { name: "Filtros analíticos" }).isVisible())
    for (const theme of ["escuro", "claro"]) {
      const themeButton = page.getByRole("button", { name: `Ativar tema ${theme}`, exact: true })
      if (await themeButton.count()) await themeButton.click()
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
      for (const [mode, testId] of [["Pontos", "occurrence-points"], ["Calor", "crime-heatmap"],
        ["Clusters", "occurrence-clusters"], ["Satélite", "satellite-map"]]) {
        const button = page.getByRole("button", { name: mode, exact: true })
        await button.click()
        assert.equal(await button.getAttribute("aria-pressed"), "true")
        const layer = page.getByTestId(testId)
        await layer.waitFor().catch(async error => {
          const text = (await page.locator("main").innerText().catch(() => "")).slice(-1400)
          throw new Error(`${viewport.width}px / ${theme} / ${mode}: ${text} ${errors.join(" | ")}`, { cause: error })
        })
        if (mode === "Pontos") {
          const count = Number(await layer.getAttribute("data-point-count"))
          assert(count > 0)
          if (await layer.getAttribute("data-renderer") === "webgl2") {
            assert.equal(await layer.evaluate(element => element.tagName), "CANVAS")
            assert.equal(await layer.getByTestId("occurrence-marker").count(), 0)
            if (viewport.width === 1440 && theme === "escuro" && process.argv.includes("--context-loss")) {
              await page.getByRole("button", { name: "Aproximar mapa", exact: true }).click()
              const camera = await page.waitForFunction(() => {
                const svg = document.querySelector("svg[data-point-camera]")
                return svg?.dataset.zoomed === "true" && svg.dataset.navigating !== "true" && svg.dataset.pointCamera
              })
              assert(await layer.evaluate(canvas => {
                const extension = canvas.getContext("webgl2").getExtension("WEBGL_lose_context")
                if (!extension) return false
                extension.loseContext()
                return true
              }))
              await page.locator('g[data-testid="occurrence-points"]').waitFor()
              assert.equal(await page.locator("svg[data-zoomed]").getAttribute("viewBox"), await camera.jsonValue())
              assert.equal(await layer.getByTestId("occurrence-marker").count(), count)
              contextLossChecked = true
            }
          } else {
            assert.equal(await layer.evaluate(element => element.tagName), "g")
            assert.equal(await layer.getByTestId("occurrence-marker").count(), count)
          }
          assert.equal(await page.getByText("Ocorrências agrupadas ou coincidentes", { exact: true }).count(), 0)
          assert.equal(await page.getByText(/ocorrências únicas no recorte aplicado|pontos geograficamente elegíveis no recorte|pontos PCDF publicados no recorte|Explore a distribuição espacial das ocorrências/).count(), 0)
          assert(await page.getByTestId("point-symbol-count").isVisible())
        } else if (mode === "Satélite") await layer.locator("path[data-ra-code]").first().waitFor()
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        results.push({ width: viewport.width, theme, mode })
      }
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log(JSON.stringify(results, null, 2))
  if (process.argv.includes("--context-loss")) {
    assert(contextLossChecked, "WebGL 2 indisponível para simular a perda de contexto.")
    console.log("Perda do WebGL: SVG recuperou o enquadramento e todos os pontos.")
  }
} finally {
  await browser.close()
}
