import { regionMesh } from "./regionMesh"
import type { RAData } from "./raMapData"

globalThis.onmessage = ({ data }: MessageEvent<readonly RAData[]>) => {
  try {
    const mesh = regionMesh(data)
    globalThis.postMessage(mesh, { transfer: [mesh.vertices.buffer, mesh.elements.buffer] })
  } catch {
    globalThis.postMessage(null)
  }
}
