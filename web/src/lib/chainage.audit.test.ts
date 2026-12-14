/**
 * Auditoría 2026-12-10 — Tanda 2.
 * B-07: márgenes y tolerancias iguales a los del worker (mismos casos que pytest, en
 *       testdata/chainage_parity.json, y mismas constantes que gps.py / chainage.py).
 * M-08: el ruido GPS con el vehículo detenido no acumula distancia.
 * M-07: si el sentido declarado contradice los 2 mojones, la vista previa bloquea el guardado.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GPS_EDGE_MARGIN_SECONDS,
  GPS_JITTER_THRESHOLD_M,
  MILESTONE_EDGE_TOLERANCE_M,
  evaluateChainageFromPoints,
  parseGpxText,
  previewChainageCalibration,
  sampleTrackAtTime,
  type ReferenceMilestoneDraft,
} from "./chainage";

// Vitest corre con cwd = web/.
const repoRoot = path.resolve(process.cwd(), "..");
const fixture = JSON.parse(
  readFileSync(path.join(repoRoot, "testdata", "chainage_parity.json"), "utf-8"),
) as {
  t0: string;
  max_gap_seconds: number;
  tolerance_m: number;
  points: [number, number, number][];
  samples: { t: number; distance_m: number | null; why: string }[];
  calibration: {
    direction: "ascendente" | "descendente";
    milestones: { slot: "A" | "B"; km: number; t: number }[];
    evaluate: { t: number; km?: number; confidence: string; why: string }[];
  };
  stopped_track: {
    points: [number, number, number][];
    expected_length_m: number;
    tolerance_m: number;
  };
};
const t0Ms = Date.parse(fixture.t0);

function gpxFrom(rows: [number, number, number][]): string {
  const trkpts = rows
    .map(
      ([t, lat, lon]) =>
        `<trkpt lat="${lat}" lon="${lon}"><time>${new Date(t0Ms + t * 1000).toISOString()}</time></trkpt>`,
    )
    .join("");
  return `<?xml version="1.0"?><gpx><trk><trkseg>${trkpts}</trkseg></trk></gpx>`;
}

function pythonConstant(file: string, name: string): number {
  const src = readFileSync(path.join(repoRoot, "worker", "src", "vial_worker", file), "utf-8");
  const m = src.match(new RegExp(`^${name}\\s*=\\s*([0-9.]+)`, "m"));
  if (!m) throw new Error(`No se encontró ${name} en ${file}`);
  return Number(m[1]);
}

function milestone(slot: "A" | "B", km: number, t: number): ReferenceMilestoneDraft {
  return {
    slot,
    km,
    method: "video_time",
    videoTimeSeconds: t,
    aheadOffsetMeters: 0,
    lat: null,
    lon: null,
  };
}

describe("paridad con el worker (B-07)", () => {
  it("usa las mismas constantes que gps.py y chainage.py", () => {
    expect(GPS_EDGE_MARGIN_SECONDS).toBe(pythonConstant("gps.py", "GPS_EDGE_MARGIN_SECONDS"));
    expect(GPS_JITTER_THRESHOLD_M).toBe(pythonConstant("gps.py", "GPS_JITTER_THRESHOLD_M"));
    expect(MILESTONE_EDGE_TOLERANCE_M).toBe(
      pythonConstant("chainage.py", "MILESTONE_EDGE_TOLERANCE_M"),
    );
  });

  it("muestrea el GPX con los mismos márgenes y huecos", () => {
    const points = parseGpxText(gpxFrom(fixture.points));
    for (const c of fixture.samples) {
      const s = sampleTrackAtTime(points, t0Ms + c.t * 1000, fixture.max_gap_seconds);
      if (c.distance_m === null) {
        expect(s, c.why).toBeNull();
      } else {
        expect(s, c.why).not.toBeNull();
        expect(Math.abs((s?.cumDistM ?? 0) - c.distance_m), c.why).toBeLessThan(
          fixture.tolerance_m,
        );
      }
    }
  });

  it("un fotograma justo en el mojón no queda como extrapolado", () => {
    const points = parseGpxText(gpxFrom(fixture.points));
    const [a, b] = fixture.calibration.milestones;
    const preview = previewChainageCalibration({
      points,
      direction: fixture.calibration.direction,
      milestoneA: milestone("A", a.km, a.t),
      milestoneB: milestone("B", b.km, b.t),
      videoOriginTimestampMs: t0Ms,
      gpsOffsetSeconds: 0,
    });
    expect(preview.valid).toBe(true);
    for (const c of fixture.calibration.evaluate) {
      const ev = evaluateChainageFromPoints({
        points,
        targetTimestampMs: t0Ms + c.t * 1000,
        direction: fixture.calibration.direction,
        kmA: a.km,
        dAMeters: preview.dAMeters ?? 0,
        dBMeters: preview.dBMeters,
        correctionFactor: preview.correctionFactor,
        mode: preview.mode,
      });
      expect(ev.confidence, c.why).toBe(c.confidence);
      if (c.km !== undefined) {
        expect(Math.abs((ev.chainageKm ?? 0) - c.km), c.why).toBeLessThan(0.0011);
      }
    }
  });
});

describe("ruido GPS detenido (M-08)", () => {
  it("5 minutos detenido con ruido de 2 m no suman distancia", () => {
    const st = fixture.stopped_track;
    const points = parseGpxText(gpxFrom(st.points));
    const total = points[points.length - 1].cumDistM;
    expect(Math.abs(total - st.expected_length_m)).toBeLessThan(st.tolerance_m);
  });
});

describe("sentido contradictorio (M-07)", () => {
  it("bloquea el guardado con un mensaje claro", () => {
    const points = parseGpxText(gpxFrom(fixture.points));
    const preview = previewChainageCalibration({
      points,
      direction: "ascendente",
      milestoneA: milestone("A", 10, 10),
      milestoneB: milestone("B", 9, 50),
      videoOriginTimestampMs: t0Ms,
      gpsOffsetSeconds: 0,
    });
    expect(preview.valid).toBe(false);
    expect(preview.error ?? "").toMatch(/sentido/i);
  });
});
