import type { regionMesh } from "@/components/map/regionMesh"
import { createMapProgram } from "@/components/map/webglPoints"

const vertex = `#version 300 es
layout(location=0) in vec2 position;
layout(location=1) in vec3 edge;
uniform vec3 camera;
uniform vec2 viewport;
uniform vec2 stroke;
out float distanceToCenter;
void main() {
  float reach = stroke.x + stroke.y;
  vec2 pixel = (position - camera.xy) * camera.z + edge.xy * reach;
  gl_Position = vec4(pixel * vec2(2.0, -2.0) / viewport, 0.0, 1.0);
  distanceToCenter = edge.z * reach;
}`

const fragment = `#version 300 es
precision highp float;
in float distanceToCenter;
uniform vec2 stroke;
uniform vec4 color;
out vec4 fragmentColor;
void main() {
  float coverage = stroke.x > 0.0
    ? 1.0 - smoothstep(stroke.x - stroke.y, stroke.x + stroke.y, abs(distanceToCenter)) : 1.0;
  fragmentColor = vec4(color.rgb * color.a, color.a) * coverage;
}`

export function createRegionRenderer(gl: WebGL2RenderingContext, mesh: ReturnType<typeof regionMesh>, rules: CSSStyleDeclaration) {
  const program = createMapProgram(gl, vertex, fragment)
  const array = gl.createVertexArray()
  const vertices = gl.createBuffer()
  const elements = gl.createBuffer()
  const dispose = () => {
    gl.deleteProgram(program)
    gl.deleteVertexArray(array)
    gl.deleteBuffer(vertices)
    gl.deleteBuffer(elements)
  }
  if (!program || !array || !vertices || !elements) { dispose(); return null }
  const rgb = (property: string) => {
    const hex = rules.getPropertyValue(property).trim()
    if (!/^#[a-f\d]{6}$/i.test(hex)) return null
    const value = parseInt(hex.slice(1), 16)
    return [(value >> 16) / 255, (value >> 8 & 255) / 255, (value & 255) / 255] as const
  }
  const fill = rgb("--heatmap-ra-fill")
  const border = rgb("--heatmap-border")
  const hoverBorder = rgb("--heatmap-border-hover")
  if (!fill || !border || !hoverBorder) { dispose(); return null }
  const camera = gl.getUniformLocation(program, "camera")
  const viewport = gl.getUniformLocation(program, "viewport")
  const stroke = gl.getUniformLocation(program, "stroke")
  const color = gl.getUniformLocation(program, "color")
  gl.bindVertexArray(array)
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices)
  gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.elements, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 20, 8)
  if (gl.getError() !== gl.NO_ERROR) { dispose(); return null }

  return {
    draw(w: number, h: number, dpr: number, x: number, y: number, scale: number,
      hovered: string | null, tiles: boolean, selected?: string) {
      gl.useProgram(program)
      gl.bindVertexArray(array)
      gl.uniform3f(camera, x, y, scale)
      gl.uniform2f(viewport, w, h)
      const dx = (w / 2 + 6) / scale, dy = (h / 2 + 6) / scale
      for (const batch of mesh.batches) {
        if (selected && batch.code !== selected) continue
        const bounds = batch.bounds
        if (bounds.x > x + dx || bounds.x + bounds.width < x - dx ||
          bounds.y > y + dy || bounds.y + bounds.height < y - dy) continue
        gl.uniform2f(stroke, 0, 0)
        gl.uniform4f(color, ...fill, tiles ? 0.23 : 1)
        gl.drawElements(gl.TRIANGLES, batch.fillCount, gl.UNSIGNED_INT, batch.fillStart * 4)
        const active = hovered === batch.code
        gl.uniform2f(stroke, active ? 1.3 : 0.45, 0.5 / dpr)
        gl.uniform4f(color, ...(active ? hoverBorder : border), 1)
        gl.drawElements(gl.TRIANGLE_STRIP, batch.strokeCount, gl.UNSIGNED_INT, batch.strokeStart * 4)
      }
    },
    dispose,
  }
}
