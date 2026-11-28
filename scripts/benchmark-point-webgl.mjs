import assert from "node:assert/strict"
import { gzipSync } from "node:zlib"
import { setTimeout as pause } from "node:timers/promises"
import { replyToAuthenticatedDetail } from "./benchmark-auth-detail.mjs"
import "./contracts-runtime.mjs"
import { encodeMapPoints, MAP_POINTS_TYPE } from "../src/contracts/map-point-list.ts"
const { catalogVersion, CONTRACT_VERSION } = await import("../src/contracts/common.ts")
const { projectLonLat } = await import("../src/components/map/raMapData.ts")

const production = "https://sentinela-eight-chi.vercel.app"
const local = new URL(process.env.SENTINELA_WEBGL_TEST_URL ?? "http://127.0.0.1:3395/pontos-ensaio")
assert.equal(local.hostname, "127.0.0.1")
const baseline = process.env.SENTINELA_WEBGL_BASELINE_URL ? new URL(process.env.SENTINELA_WEBGL_BASELINE_URL) : null
if (baseline) assert.equal(baseline.hostname, "127.0.0.1")
const targets = baseline ? [["before", baseline], ["after", local]] : [["local", local]]
const profiles = (process.env.SENTINELA_WEBGL_PROFILE ?? "full").split(",")
const compareSvg = process.argv.includes("--compare-svg")
const requireGpuRegions = process.argv.includes("--require-gpu-regions")
const real = process.argv.includes("--real")
if (real) {
  delete process.env.DEBUG
  delete process.env.PWDEBUG
}
const { chromium } = await import("playwright-core")
const repeats = Number(process.env.SENTINELA_WEBGL_REPETITIONS ?? 3)
const volumes = (process.env.SENTINELA_WEBGL_VOLUMES ?? "5460,60000,100000,200000,350000").split(",").map(Number)
const meta = { contractVersion: CONTRACT_VERSION, catalogVersion, execution: { mode: "operacional", persisted: false } }
const browser = await chromium.launch({ channel: "msedge", headless: !real && !process.argv.includes("--headed") })
const viewport = { width: 1440, height: 900 }
const results = []
const screenshots = new Map()
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null
}
let stage = "preparação"
const pointLayer = page => page.getByTestId("occurrence-points")
const button = (page, name) => page.getByRole("button", { name, exact: true })
const frame = page => page.locator("svg[data-zoomed]").first()
const camera = svg => svg.evaluate(element => element.dataset.pointCamera ?? element.getAttribute("viewBox"))

function synthetic(count) {
  let seed = 1391
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  return Array.from({ length: count }, (_, index) => ({
    id: `a0000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    latitude: -15.70 - random() * .26, longitude: -47.72 - random() * .34,
    raCode: index % 2 ? "RA-01" : "RA-02", publicationStatus: "pcdf_crs_unverified",
  }))
}

async function beginFrames(page) {
  await page.evaluate(() => {
    const svg = document.querySelector("svg[data-zoomed]")
    const data = { frames: [], animation: 0, camera: null, changes: 0 }
    window.pointProfile = data
    const measure = now => {
      if (svg.dataset.navigating === "true") {
        const camera = svg.dataset.pointCamera ?? svg.getAttribute("viewBox")
        if (camera !== data.camera) {
          data.camera = camera
          data.changes++
        }
        data.frames.push(now)
      }
      data.animation = requestAnimationFrame(measure)
    }
    data.animation = requestAnimationFrame(measure)
  })
}

async function endFrames(page) {
  return page.evaluate(() => {
    const { frames, animation, changes } = window.pointProfile
    cancelAnimationFrame(animation)
    const fps = count => frames.length < 2 ? null : Math.round(1000 * (count - 1) / (frames.at(-1) - frames[0]))
    return { fps: fps(frames.length), cameraFps: fps(changes) }
  })
}

function windowCadence(page) {
  return page.evaluate(() => new Promise(resolve => {
    let first, frames = 0
    const tick = now => {
      first ??= now
      if (++frames < 8) requestAnimationFrame(tick)
      else resolve({ idleFps: Math.round(1000 * (frames - 1) / (now - first)),
        visible: document.visibilityState, focused: document.hasFocus() })
    }
    requestAnimationFrame(tick)
  }))
}

async function navigation(page, onZoom) {
  const svg = frame(page)
  const before = await camera(svg)
  await beginFrames(page)
  await button(page, "Aproximar mapa").click()
  await page.waitForFunction(original => {
    const svg = document.querySelector("svg[data-zoomed]")
    return svg && (svg.dataset.pointCamera ?? svg.getAttribute("viewBox")) !== original && svg.dataset.navigating !== "true"
  }, before)
  const zoom = await endFrames(page)
  const zoomed = await camera(svg)
  await onZoom?.()
  const bounds = await svg.boundingBox()
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await beginFrames(page)
  await page.mouse.down()
  await page.mouse.move(x + 100, y + 65, { steps: 30 })
  await page.mouse.up()
  const pan = await endFrames(page)
  assert.notEqual(await camera(svg), zoomed, "The map must pan after zoom.")
  await button(page, "Restaurar enquadramento do mapa").click()
  return { zoom, pan }
}

async function fromProduction() {
  const context = await browser.newContext({ viewport, locale: "pt-BR" })
  const page = await context.newPage()
  await page.goto(`${production}/mapa-criminal`, { waitUntil: "domcontentloaded" })
  if (new URL(page.url()).pathname === "/login") {
    console.log("Aguardando login institucional na janela de teste do Edge.")
    await page.waitForURL(url => url.origin === production && !url.pathname.startsWith("/login") &&
      !url.pathname.startsWith("/auth") && url.pathname !== "/", { timeout: 20 * 60 * 1000, waitUntil: "domcontentloaded" })
  }
  const responsePromise = page.waitForResponse(response => response.url().includes("/api/v1/analytics/persistente?"), { timeout: 45000 })
  await page.goto(`${production}/mapa-criminal`, { waitUntil: "domcontentloaded" })
  const response = await responsePromise
  assert.equal(response.status(), 200)
  const body = await response.body()
  const { data } = JSON.parse(body)
  assert.equal(data.pointsTruncated, false)
  assert.equal(data.points.length, data.eligiblePoints)
  const details = async id => {
    const { status, body } = await page.evaluate(async id => {
      const query = new URLSearchParams({ area: "consolidadas", view: "detalhe", id })
      const response = await fetch(`/api/v1/ocorrencias/consulta?${query}`)
      return { status: response.status, body: await response.text() }
    }, id)
    return { status: () => status, body: () => body }
  }
  const timing = await page.evaluate(() => performance.getEntriesByType("resource")
    .filter(entry => entry.name.includes("/api/v1/analytics/persistente?"))
    .map(({ duration, encodedBodySize }) => ({ duration, encodedBodySize })).at(-1))
  const binary = encodeMapPoints(data.points.toSorted((a, b) => a.id.localeCompare(b.id)))
  console.log(JSON.stringify({ productionSvg: { points: data.points.length, jsonBytes: body.length, ...timing,
    candidateBinaryBytes: binary.length, candidateGzipBytes: gzipSync(binary).length } }))
  return { data, details }
}

async function comparePixels(page, first, second) {
  return page.evaluate(async ([svg, gl]) => {
    async function pixels(encoded) {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + encoded)).blob())
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext("2d")
      context.drawImage(bitmap, 0, 0)
      return context.getImageData(0, 0, canvas.width, canvas.height)
    }
    const [a, b] = await Promise.all([pixels(svg), pixels(gl)])
    if (a.data.length !== b.data.length) return { equalViewport: false }
    const red = (pixels, i) => pixels[i] > 105 && pixels[i] - pixels[i + 1] > 23 && pixels[i] - pixels[i + 2] > 18
    let mask = 0, totalDelta = 0, highDelta = 0, redSvg = 0, redWebgl = 0, sceneChanged = 0, sceneHighDelta = 0
    for (let i = 0; i < a.data.length; i += 4) {
      const ra = red(a.data, i), rb = red(b.data, i)
      const delta = Math.max(Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]))
      sceneChanged += Number(delta >= 8)
      sceneHighDelta += Number(delta >= 32)
      if (!ra && !rb) continue
      redSvg += Number(ra)
      redWebgl += Number(rb)
      mask++
      totalDelta += delta
      highDelta += Number(delta >= 32)
    }
    return { equalViewport: true, pointPixelsSvg: redSvg, pointPixelsWebgl: redWebgl,
      meanChannelDelta: Math.round(10 * totalDelta / mask) / 10, pointPixelsDeltaAbove32: Math.round(1000 * highDelta / mask) / 10,
      scenePixelsDeltaAbove8: sceneChanged, scenePixelsDeltaAbove32: sceneHighDelta, scenePixels: a.data.length / 4 }
  }, [first, second])
}

async function waitForBuilds() {
  const deadline = Date.now() + 180000
  for (const [, url] of targets) {
    while (true) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(4000) })
        await response.body?.cancel()
        if (response.ok) break
      } catch { /* The local build may still be starting. */ }
      if (Date.now() > deadline) throw new Error("Build local indisponível.")
      await pause(1500)
    }
  }
}

async function checkRealInteraction(page, data, renderer) {
  const projected = data.points.slice(-100).map(point => projectLonLat(point.longitude, point.latitude))
  const hit = await frame(page).evaluate((svg, positions) => {
    const matrix = svg.getScreenCTM()
    const bounds = svg.getBoundingClientRect()
    return positions.map(point => new DOMPoint(point.x, point.y).matrixTransform(matrix))
      .filter(point => point.x > bounds.left + 16 && point.x < bounds.right - 52 &&
        point.y > bounds.top + 16 && point.y < bounds.bottom - 16)
      .map(({ x, y }) => ({ x, y }))[0]
  }, projected)
  assert(hit, "Foi preciso um ponto visível para testar o picking.")
  if (renderer === "webgl2") {
    const keyboard = page.getByRole("button", { name: /^Detalhes da ocorrência em .*1 de \d+$/ })
    await keyboard.focus()
    await keyboard.press("ArrowRight")
    await page.getByRole("button", { name: /^Detalhes da ocorrência em .*2 de \d+$/ }).waitFor()
    await page.getByRole("button", { name: /^Detalhes da ocorrência em .*2 de \d+$/ }).press("Tab")
  }
  const hoverStarted = performance.now()
  await page.mouse.move(hit.x, hit.y)
  await page.getByTestId("occurrence-point-halo").waitFor()
  const tooltip = page.getByRole("tooltip")
  await tooltip.getByText("Natureza criminal", { exact: true }).waitFor()
  await tooltip.getByText("Vínculo territorial", { exact: true }).waitFor()
  await tooltip.getByText("CRS de origem sem comprovação formal.", { exact: false }).waitFor()
  const tooltipMs = Math.round(performance.now() - hoverStarted)
  await button(page, "Pontos").hover()
  await page.getByTestId("occurrence-point-halo").waitFor({ state: "hidden" })
  await tooltip.waitFor({ state: "hidden" })
  await page.mouse.click(hit.x, hit.y)
  await page.waitForURL(url => url.pathname === "/ocorrencias" && url.searchParams.has("ocorrencia"))
  return tooltipMs
}

async function sample(data, renderer, details, target = targets[0], profile = profiles[0]) {
  const [version, url] = target
  const baseOnly = profile === "base" || profile === "camera" || process.argv.includes("--base-only")
  const simple = profile === "low-instrumentation"
  const context = await browser.newContext({ viewport, locale: "pt-BR" })
  if (renderer === "svg") await context.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === "webgl2" ? null : get.call(this, type, ...args)
    }
  })
  if (renderer === "webgl2" && !simple) await context.addInitScript(({ baseOnly }) => {
    const draw = WebGL2RenderingContext.prototype.drawArraysInstanced
    const upload = WebGL2RenderingContext.prototype.bufferData
    WebGL2RenderingContext.prototype.bufferData = function (target, ...args) {
      if (target === this.ARRAY_BUFFER) window.pointUploads = (window.pointUploads ?? 0) + 1
      upload.call(this, target, ...args)
    }
    WebGL2RenderingContext.prototype.drawArraysInstanced = function (mode, start, vertices, count) {
      window.pointInstancesDrawn = count
      if (!baseOnly) draw.call(this, mode, start, vertices, count)
    }
  }, { baseOnly })
  const page = await context.newPage()
  await page.bringToFront()
  page.setDefaultTimeout(45000)
  const issues = []
  page.on("pageerror", error => issues.push(error.message))
  let requests = 0
  const encoded = encodeMapPoints(data.points.toSorted((a, b) => a.id.localeCompare(b.id)))
  const payload = gzipSync(encoded, { level: 6 })
  await page.route(/^https:\/\//, route => route.abort())
  if (process.argv.includes("--cached-tiles")) {
    const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">' +
      '<path fill="#45515b" d="M0 0h256v256H0z"/><path fill="none" stroke="#67737d" stroke-width="3" ' +
      'd="M0 25l256 40M0 120l256 70M0 210l256 25M25 0l10 256M106 0l20 256M230 0l10 256"/></svg>'
    await page.route(requestUrl => requestUrl.hostname === "tiles.stadiamaps.com",
      route => route.fulfill({ body: tile, contentType: "image/svg+xml" }))
  }
  await page.route(url => url.pathname === "/api/v1/analytics/persistente", route => route.fulfill({ json: {
    success: true, meta, data: { ...data, points: renderer === "svg" ? data.points.slice(0, 10000) : [],
      pointsTruncated: renderer !== "svg" || data.points.length > 10000 },
  } }))
  await page.route(url => url.pathname === "/api/v1/analytics/pontos", route => {
    requests++
    return route.fulfill({ body: Buffer.from(encoded), contentType: MAP_POINTS_TYPE })
  })
  if (details) await page.route(url => url.pathname === "/api/v1/ocorrencias/consulta" &&
    url.searchParams.get("view") === "detalhe" && url.searchParams.get("area") === "consolidadas",
  route => replyToAuthenticatedDetail(route, details))
  try {
    stage = "abertura da camada"
    const cdp = simple ? null : await context.newCDPSession(page)
    await cdp?.send("Performance.enable")
    const metricsNow = async () => cdp ? Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics
      .map(({ name, value }) => [name, value])) : {}
    const opened = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 120000 })
    assert.equal(opened.status(), 200)
    await button(page, "Pontos").waitFor()
    await page.locator('[data-testid="analytics-total"]').waitFor()
    const started = performance.now()
    await button(page, "Pontos").click()
    const selector = `[data-testid="occurrence-points"][data-point-count="${data.points.length}"]`
    const layer = page.locator(selector)
    await layer.waitFor().catch(async error => {
      const alerts = await page.getByRole("alert").allTextContents()
      const counts = await pointLayer(page).evaluateAll(layers => layers.map(layer => layer.dataset.pointCount))
      throw new Error(`${renderer} ${data.points.length}: requisições=${requests}, camadas=${counts}, alertas=${alerts}, erros=${issues}`, { cause: error })
    })
    assert.equal(await layer.evaluate(element => element.tagName.toLowerCase()), renderer === "svg" ? "g" : "canvas")
    if (requireGpuRegions && renderer === "webgl2" && (!baseline || version === "after")) {
      await page.locator('[data-renderer="webgl-regions"]').waitFor()
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (renderer === "webgl2" && !simple) assert.equal(await page.evaluate(() => window.pointInstancesDrawn), data.points.length)
    const initialMs = Math.round(performance.now() - started)
    assert.equal(await page.getByText("Ocorrências agrupadas ou coincidentes", { exact: true }).count(), 0)
    stage = "comparação visual"
    if (process.argv.includes("--visual") && data.points.length === volumes[0] &&
      !screenshots.has(baseline ? version : renderer)) {
      await page.locator('[data-testid="analytics-eligible-points"]').waitFor()
      await button(page, "Pontos").hover()
      if (process.argv.includes("--cached-tiles")) {
        await page.locator('[data-street-tile="loaded"]').first().waitFor()
      }
      const screenshot = await frame(page).screenshot()
      screenshots.set(baseline ? version : renderer, screenshot.toString("base64"))
      const pair = baseline ? ["before", "after"] : ["svg", "webgl2"]
      if (pair.every(key => screenshots.has(key))) console.log(JSON.stringify({
        visual: await comparePixels(page, ...pair.map(key => screenshots.get(key))),
      }))
    }
    if (profile === "no-tiles" || profile === "camera") {
      await page.addStyleTag({ content: '[data-testid="street-basemap"]{ display:none !important }' })
    }
    if (profile === "no-regions" || profile === "camera") {
      await page.addStyleTag({ content: "svg[data-zoomed] path[role=button]{ display:none !important }" })
    }
    const cadence = await windowCadence(page)
    const countBeforeMovement = requests
    const uploadsBeforeMovement = await page.evaluate(() => window.pointUploads)
    const firstMetrics = await metricsNow()
    const zoomKey = `${version}/zoom`
    stage = "navegação"
    const { zoom, pan } = await navigation(page, baseline && process.argv.includes("--visual") &&
      data.points.length === volumes[0] && !screenshots.has(zoomKey) ? async () => {
        screenshots.set(zoomKey, (await frame(page).screenshot()).toString("base64"))
        if (screenshots.has("before/zoom") && screenshots.has("after/zoom")) console.log(JSON.stringify({
          visualZoom: await comparePixels(page, screenshots.get("before/zoom"), screenshots.get("after/zoom")),
        }))
      } : undefined)
    assert.equal(requests, countBeforeMovement)
    assert.equal(await page.evaluate(() => window.pointUploads), uploadsBeforeMovement)
    assert.equal(Number(await pointLayer(page).getAttribute("data-point-count")), data.points.length)
    const metrics = await metricsNow()
    const gpu = renderer === "webgl2" ? await layer.evaluate(canvas => {
      const gl = canvas.getContext("webgl2")
      const extension = gl.getExtension("WEBGL_debug_renderer_info")
      return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null
    }) : undefined
    if (process.argv.includes("--fallback") && renderer === "webgl2" && data.points.length === volumes[0]) {
      await layer.evaluate(canvas => canvas.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext())
      await page.locator(`g${selector}`).waitFor()
      assert.equal(await pointLayer(page).getByTestId("occurrence-marker").count(), data.points.length)
      assert.equal(await page.locator('[data-renderer="webgl-regions"]').count(), 0)
    }
    assert.deepEqual(issues, [])
    stage = "interação com uma ocorrência"
    const tooltipMs = details && renderer === "webgl2" && !process.argv.includes("--fallback") &&
      !process.argv.includes("--performance-only") ? await checkRealInteraction(page, data, renderer) : undefined
    return { count: data.points.length, version, profile, renderer: baseOnly ? "base-only" : renderer,
      initialMs, zoomFps: zoom.fps, panFps: pan.fps, zoomCameraFps: zoom.cameraFps, panCameraFps: pan.cameraFps,
      heapMiB: Math.round(metrics.JSHeapUsedSize / 2 ** 20), domNodes: metrics.Nodes,
      layoutMs: Math.round(1000 * (metrics.LayoutDuration - firstMetrics.LayoutDuration)),
      styleMs: Math.round(1000 * (metrics.RecalcStyleDuration - firstMetrics.RecalcStyleDuration)),
      gpuPositionBytes: renderer === "webgl2" ? 8 * data.points.length : undefined,
      binaryBytes: encoded.length, compressedBytes: payload.length, gpu, tooltipMs, ...cadence }
  } finally {
    await page.unrouteAll({ behavior: "wait" })
    await context.close()
  }
}

try {
  if (real) {
    const { data, details } = await fromProduction()
    stage = "espera dos builds locais"
    await waitForBuilds()
    for (let i = 0; i < repeats; i++) for (const target of targets) for (const renderer of baseline ?
      [compareSvg && target[0] === "before" ? "svg" : "webgl2"] : ["svg", "webgl2"]) {
      const result = await sample(data, renderer, details, target)
      results.push(result)
      console.log(JSON.stringify(result))
    }
  } else {
    await waitForBuilds()
    for (const count of volumes) {
      const points = synthetic(count)
      const data = { total: count, mapTotal: count, byRa: [], byNature: [], timeline: [], weekday: null, hour: null,
        regions: [], natures: [], categories: [], points, heatReference: [],
        pointsTruncated: false, heatUnavailable: false, eligiblePoints: count }
      for (const renderer of count === volumes[0] && !process.argv.includes("--gpu-only") ? ["svg", "webgl2"] : ["webgl2"]) {
        for (const profile of profiles) for (let i = 0; i < repeats; i++) for (const target of targets) {
          const result = await sample(data, renderer, undefined, target, profile)
          results.push(result)
          console.log(JSON.stringify(result))
        }
      }
      await pause(150)
    }
  }
  const groupOf = result => `${result.version}/${result.count}/${result.renderer}/${result.profile}`
  for (const group of new Set(results.map(groupOf))) {
    const filtered = results.filter(result => groupOf(result) === group)
    const metrics = ["initialMs", "idleFps", "zoomFps", "panFps", "zoomCameraFps", "panCameraFps", "heapMiB", "domNodes", "layoutMs", "styleMs"]
    console.log(JSON.stringify({ median: group, ...Object.fromEntries(metrics.map(name => [name, median(filtered.map(result => result[name]))])) }))
  }
} catch (error) {
  if (!real) throw error
  console.error(`O ensaio autenticado foi interrompido na etapa de ${stage}. Os diagnósticos da sessão foram omitidos.`)
  process.exitCode = 1
} finally {
  if (real) await browser.close().catch(() => { process.exitCode = 1 })
  else await browser.close()
}
