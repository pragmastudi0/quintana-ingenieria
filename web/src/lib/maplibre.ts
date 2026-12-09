export const MAPLIBRE_WORKER_URL = "/maplibre-gl-worker.mjs";

export async function loadMapLibre() {
  const maplibregl = await import("maplibre-gl");
  maplibregl.setWorkerUrl?.(MAPLIBRE_WORKER_URL);
  return maplibregl;
}
