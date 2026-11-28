import type { RAData } from "@/components/map/raMapData"
import type { regionMesh } from "@/components/map/regionMesh"

export type RegionMesh = ReturnType<typeof regionMesh>
const pendingMeshes = new WeakMap<readonly RAData[], Promise<RegionMesh | null>>()

export function loadRegionMesh(regions: readonly RAData[]) {
  let pending = pendingMeshes.get(regions)
  if (!pending) {
    pending = new Promise<RegionMesh | null>(resolve => {
      const worker = new Worker(new URL("./regionMesh.worker.ts", import.meta.url), { type: "module" })
      const finish = (mesh: RegionMesh | null) => { worker.terminate(); resolve(mesh) }
      worker.onmessage = ({ data }: MessageEvent<RegionMesh | null>) => finish(data)
      worker.onerror = () => finish(null)
      worker.onmessageerror = () => finish(null)
      try { worker.postMessage(regions) } catch { finish(null) }
    })
    pendingMeshes.set(regions, pending)
  }
  return pending
}
