import { describe, expect, it } from "vitest";
import {
  formatChainageKmPlusM,
  formatMmssSeconds,
  parseGpxText,
  parseMmssSeconds,
  previewChainageCalibration,
  type BrowserGpsPoint,
} from "./chainage";

function makeStraightTrack(seconds = 100, speedMps = 20): BrowserGpsPoint[] {
  const startMs = Date.parse("2026-08-01T14:00:00Z");
  const degPerM = 1 / 111_194.9;
  const pts: BrowserGpsPoint[] = [];
  for (let s = 0; s <= seconds; s++) {
    pts.push({
      timestampMs: startMs + s * 1000,
      lat: -31.42 + s * speedMps * degPerM,
      lon: -64.188,
      cumDistM: s * speedMps,
    });
  }
  return pts;
}

describe("chainage calculation & formatting (TS)", () => {
  it("formatea progresivas km+metros y mm:ss con décimas", () => {
    expect(formatChainageKmPlusM(12.34)).toBe("km 12+340");
    expect(formatChainageKmPlusM(12.9999)).toBe("km 13+000");
    expect(parseMmssSeconds("03:15.5")).toBe(195.5);
    expect(formatMmssSeconds(195.5)).toBe("03:15.5");
  });

  it("calcula factor f, advertencias y equivalencia instante vs coordenada", () => {
    const pts = makeStraightTrack(100, 20);
    const originMs = pts[0].timestampMs;

    const preview = previewChainageCalibration({
      points: pts,
      direction: "ascendente",
      milestoneA: {
        slot: "A",
        km: 10.0,
        method: "video_time",
        videoTimeSeconds: 20,
        aheadOffsetMeters: 0,
        lat: null,
        lon: null,
      },
      milestoneB: {
        slot: "B",
        km: 11.2, // 1.2 km sobre 1.0 km -> f = 1.2 (> 1.05)
        method: "video_time",
        videoTimeSeconds: 70,
        aheadOffsetMeters: 0,
        lat: null,
        lon: null,
      },
      videoOriginTimestampMs: originMs,
      gpsOffsetSeconds: 0,
    });

    expect(preview.valid).toBe(true);
    expect(preview.correctionFactor).toBeCloseTo(1.2, 2);
    expect(preview.warnings.join(" ")).toContain("Revisá los mojones");

    // Coordenada equivalente debe dar dA == 400 m
    const byCoord = previewChainageCalibration({
      points: pts,
      direction: "ascendente",
      milestoneA: {
        slot: "A",
        km: 10.0,
        method: "coordinate",
        videoTimeSeconds: null,
        aheadOffsetMeters: 0,
        lat: pts[20].lat,
        lon: pts[20].lon,
      },
      videoOriginTimestampMs: originMs,
      gpsOffsetSeconds: 0,
    });
    expect(byCoord.dAMeters).toBeCloseTo(400, 0);
  });

  it("parsea XML GPX con puntos ordenados y distancia acumulada", () => {
    const gpx = `<?xml version="1.0"?>
      <gpx version="1.1"><trk><trkseg>
        <trkpt lat="-31.4200" lon="-64.1880"><time>2026-08-01T14:00:00Z</time></trkpt>
        <trkpt lat="-31.4191" lon="-64.1880"><time>2026-08-01T14:00:05Z</time></trkpt>
      </trkseg></trk></gpx>`;
    const parsed = parseGpxText(gpx);
    expect(parsed).toHaveLength(2);
    expect(parsed[1].cumDistM).toBeGreaterThan(95);
    expect(parsed[1].cumDistM).toBeLessThan(105);
  });
});
