/** El lector sin DOMParser (render en el servidor) da lo mismo que el del navegador. */
import { describe, expect, it } from "vitest";
import { parseGpxText } from "@/lib/chainage";

const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="iPhone" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><time>2026-12-09T09:59:00Z</time></metadata>
<trk><name>E96</name><trkseg>
  <trkpt lat="-31.420000" lon="-64.180000"><ele>500.1</ele><time>2026-12-09T10:00:00Z</time><extensions><speed>12</speed></extensions></trkpt>
  <trkpt lon="-64.180100" lat="-31.419000">
    <time>2026-12-09T10:00:30.500Z</time>
  </trkpt>
  <trkpt lat="-31.418500" lon="-64.180200"/>
  <trkpt lat='-31.402014' lon='-64.180000'><time>2026-12-09T10:02:00Z</time></trkpt>
  <trkpt lat="-31.410000" lon="-64.180000"><time>2026-12-09T10:01:10Z</time></trkpt>
  <trkpt lat="-31.410000" lon="-64.180000"><time>2026-12-09T10:01:10Z</time></trkpt>
  <trkpt lat="x" lon="-64.180000"><time>2026-12-09T10:03:00Z</time></trkpt>
</trkseg></trk></gpx>`;

describe("lectura de GPX con y sin DOMParser", () => {
  it("da los mismos puntos, en el mismo orden y con la misma distancia acumulada", () => {
    const withDom = parseGpxText(GPX);
    const saved = globalThis.DOMParser;
    // @ts-expect-error se quita a propósito para simular el servidor
    delete globalThis.DOMParser;
    try {
      const withoutDom = parseGpxText(GPX);
      expect(withoutDom).toEqual(withDom);
      expect(withDom).toHaveLength(4);
    } finally {
      globalThis.DOMParser = saved;
    }
  });
});
