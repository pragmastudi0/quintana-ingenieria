import { describe, expect, it } from "vitest";
import {
  extractGpxTimeRange,
  pairVideosWithGpx,
  type BatchGpxMeta,
  type BatchVideoMeta,
} from "./batch-pairing";

describe("batch pairing (videos + GPX por horario y por orden de nombre)", () => {
  it("empareja automáticamente por ventana horaria aunque los nombres no coincidan", () => {
    const videos: BatchVideoMeta[] = [
      {
        key: "v1",
        filename: "IMG_9001.MOV",
        durationSeconds: 300,
        recordedAtMs: Date.parse("2026-08-01T14:00:00Z"),
      },
      {
        key: "v2",
        filename: "CLIP_0002.MOV",
        durationSeconds: 300,
        recordedAtMs: Date.parse("2026-08-01T16:10:00Z"),
      },
    ];
    const gpx: BatchGpxMeta[] = [
      {
        key: "g-tarde",
        filename: "a_tarde.gpx", // alfabéticamente primero, pero horario 16:00
        startMs: Date.parse("2026-08-01T16:00:00Z"),
        endMs: Date.parse("2026-08-01T16:30:00Z"),
      },
      {
        key: "g-siesta",
        filename: "z_siesta.gpx",
        startMs: Date.parse("2026-08-01T13:55:00Z"),
        endMs: Date.parse("2026-08-01T14:20:00Z"),
      },
    ];

    const matches = pairVideosWithGpx(videos, gpx);
    expect(matches).toEqual([
      { videoKey: "v1", gpxKey: "g-siesta", matchMethod: "timestamp" },
      { videoKey: "v2", gpxKey: "g-tarde", matchMethod: "timestamp" },
    ]);
  });

  it("hace fallback por orden alfabético de nombre cuando faltan horas de grabación", () => {
    const videos: BatchVideoMeta[] = [
      { key: "v2", filename: "tramo_02.mp4", durationSeconds: 120, recordedAtMs: null },
      { key: "v1", filename: "tramo_01.mp4", durationSeconds: 120, recordedAtMs: null },
    ];
    const gpx: BatchGpxMeta[] = [
      { key: "g2", filename: "gps_02.gpx", startMs: null, endMs: null },
      { key: "g1", filename: "gps_01.gpx", startMs: null, endMs: null },
    ];

    const matches = pairVideosWithGpx(videos, gpx);
    const byVideo = Object.fromEntries(matches.map((m) => [m.videoKey, m]));
    expect(byVideo.v1).toEqual({
      videoKey: "v1",
      gpxKey: "g1",
      matchMethod: "filename_order",
    });
    expect(byVideo.v2).toEqual({
      videoKey: "v2",
      gpxKey: "g2",
      matchMethod: "filename_order",
    });
  });

  it("extrae rango horario desde XML GPX", () => {
    const gpx = `<?xml version="1.0"?>
      <gpx version="1.1"><trk><trkseg>
        <trkpt lat="-31.42" lon="-64.18"><time>2026-08-01T10:00:00Z</time></trkpt>
        <trkpt lat="-31.41" lon="-64.18"><time>2026-08-01T10:15:30Z</time></trkpt>
      </trkseg></trk></gpx>`;
    const range = extractGpxTimeRange(gpx);
    expect(range.startMs).toBe(Date.parse("2026-08-01T10:00:00Z"));
    expect(range.endMs).toBe(Date.parse("2026-08-01T10:15:30Z"));
  });
});
