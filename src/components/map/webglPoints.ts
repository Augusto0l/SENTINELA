import type { MapOccurrence } from "@/components/map/MapaDF"

const vertex = `#version 300 es
layout (location=0) in vec2 position;
uniform vec4 camera;
uniform vec2 viewport;
uniform float size;
uniform int selected;
out vec2 pixel;
flat out float focused;
void main() {
  vec2 corner = vec2(float((gl_VertexID & 1) * 2 - 1), float((gl_VertexID / 2) * 2 - 1));
  pixel = corner * size;
  vec2 center = (position - camera.xy) * camera.z;
  vec2 p = center + pixel;
  gl_Position = vec4(p.x * 2.0 / viewport.x, -p.y * 2.0 / viewport.y, 0.0, 1.0);
  focused = gl_InstanceID == selected ? 1.0 : 0.0;
}`

const fragment = `#version 300 es
precision highp float;
in vec2 pixel;
flat in float focused;
uniform float radius;
uniform float density;
out vec4 color;

float coverage(float r) {
  return clamp((r - length(pixel)) * density + 0.5, 0.0, 1.0);
}

void main() {
  float fillAlpha = coverage(radius);
  float strokeAlpha = (coverage(radius + 0.3) - coverage(radius - 0.3)) * mix(0.65, 1.0, focused);
  vec3 fillColor = vec3(239.0, 68.0, 68.0) / 255.0;
  vec3 edgeColor = mix(vec3(254.0, 202.0, 202.0), vec3(147.0, 197.0, 253.0), focused) / 255.0;
  float base = fillAlpha * (1.0 - strokeAlpha);
  color = 0.95 * vec4(fillColor * base + edgeColor * strokeAlpha, base + strokeAlpha);
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

export function createMapProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string) {
  const vs = compile(gl, gl.VERTEX_SHADER, vertexSource)
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource)
  const program = gl.createProgram()
  if (vs && fs && program) {
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
  }
  if (vs) gl.deleteShader(vs)
  if (fs) gl.deleteShader(fs)
  if (program && gl.getProgramParameter(program, gl.LINK_STATUS)) return program
  gl.deleteProgram(program)
  return null
}

export function createPointRenderer(gl: WebGL2RenderingContext) {
  const program = createMapProgram(gl, vertex, fragment)
  const buffer = gl.createBuffer()
  const array = gl.createVertexArray()
  const dispose = () => {
    gl.deleteBuffer(buffer)
    gl.deleteVertexArray(array)
    gl.deleteProgram(program)
  }
  if (!program || !buffer || !array) {
    dispose()
    return null
  }
  const camera = gl.getUniformLocation(program, "camera")
  const viewport = gl.getUniformLocation(program, "viewport")
  const radius = gl.getUniformLocation(program, "radius")
  const size = gl.getUniformLocation(program, "size")
  const density = gl.getUniformLocation(program, "density")
  const selected = gl.getUniformLocation(program, "selected")
  gl.useProgram(program)
  gl.bindVertexArray(array)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.vertexAttribDivisor(0, 1)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.clearColor(0, 0, 0, 0)

  return {
    upload(positions: Float32Array<ArrayBuffer>, selectedIndex: number) {
      gl.useProgram(program)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW)
      gl.uniform1i(selected, selectedIndex)
      return gl.getError() === gl.NO_ERROR
    },
    draw(w: number, h: number, dpr: number, x: number, y: number, scale: number, r: number, count: number,
      paintBase?: () => void) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.clear(gl.COLOR_BUFFER_BIT)
      paintBase?.()
      gl.useProgram(program)
      gl.bindVertexArray(array)
      gl.uniform4f(camera, x, y, scale, 0)
      gl.uniform2f(viewport, w, h)
      gl.uniform1f(radius, r)
      gl.uniform1f(size, r + 0.3 + 1 / dpr)
      gl.uniform1f(density, dpr)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
    },
    dispose,
  }
}

const CELL = 24
const key = (column: number, row: number) => `${column}:${row}`

export function prepareMapPoints(points: readonly MapOccurrence[]) {
  const positions = new Float32Array(points.length * 2)
  const cells = new Map<string, number[]>()
  const selectable: number[] = []
  points.forEach(({ x, y, occurrenceId }, index) => {
    positions[index * 2] = x
    positions[index * 2 + 1] = y
    if (!occurrenceId) return
    selectable.push(index)
    const cell = key(Math.floor(x / CELL), Math.floor(y / CELL))
    const bucket = cells.get(cell)
    if (bucket) bucket.push(index)
    else cells.set(cell, [index])
  })
  return {
    positions, selectable,
    hit(x: number, y: number, radius: number) {
      let top = -1
      for (let row = Math.floor((y - radius) / CELL); row <= Math.floor((y + radius) / CELL); row++) {
        for (let col = Math.floor((x - radius) / CELL); col <= Math.floor((x + radius) / CELL); col++) {
          const bucket = cells.get(key(col, row))
          if (!bucket) continue
          for (let i = bucket.length - 1; i >= 0 && bucket[i] > top; i--) {
            const index = bucket[i]
            const point = points[index]
            if ((point.x - x) ** 2 + (point.y - y) ** 2 <= radius ** 2) {
              top = index
              break
            }
          }
        }
      }
      return points[top]
    },
  }
}
