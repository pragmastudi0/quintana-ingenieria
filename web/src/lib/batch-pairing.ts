export interface BatchVideoMeta {
  key: string;
  filename: string;
  durationSeconds: number | null;
  recordedAtMs: number | null;
}

export interface BatchGpxMeta {
  key: string;
  filename: string;
  startMs: number | null;
  endMs: number | null;
}

export type PairMatchMethod = "timestamp" | "filename_order" | "manual" | "none";

export interface VideoGpxMatch {
  videoKey: string;
  gpxKey: string | null;
  matchMethod: PairMatchMethod;
}

export function extractGpxTimeRange(gpxXml: string): {
  startMs: number | null;
  endMs: number | null;
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxXml, "application/xml");
  const trkpts = Array.from(doc.querySelectorAll("trkpt time"));
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;

  for (const node of trkpts) {
    const raw = node.textContent?.trim();
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) continue;
    if (ms < minMs) minMs = ms;
    if (ms > maxMs) maxMs = ms;
  }

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
    return { startMs: null, endMs: null };
  }
  return { startMs: minMs, endMs: maxMs };
}

export function pairVideosWithGpx(
  videos: BatchVideoMeta[],
  gpxList: BatchGpxMeta[],
): VideoGpxMatch[] {
  if (videos.length === 0) return [];
  if (gpxList.length === 0) {
    return videos.map((v) => ({
      videoKey: v.key,
      gpxKey: null,
      matchMethod: "none",
    }));
  }

  const gpxWithTime = gpxList.filter(
    (g) => g.startMs !== null && g.endMs !== null,
  );
  const toleranceMs = 60_000;

  const sortedGpxByName = [...gpxList].sort((a, b) =>
    a.filename.localeCompare(b.filename, undefined, { numeric: true }),
  );
  const sortedVideosByName = [...videos].sort((a, b) =>
    a.filename.localeCompare(b.filename, undefined, { numeric: true }),
  );
  const nameOrderByVideoKey = new Map<string, string>();
  sortedVideosByName.forEach((v, idx) => {
    const fallback =
      sortedGpxByName.length === 1
        ? sortedGpxByName[0]
        : sortedGpxByName[idx] ?? null;
    if (fallback) {
      nameOrderByVideoKey.set(v.key, fallback.key);
    }
  });

  return videos.map((video) => {
    if (video.recordedAtMs !== null && gpxWithTime.length > 0) {
      const vStart = video.recordedAtMs;
      const vEnd =
        vStart + Math.max(10_000, (video.durationSeconds ?? 60) * 1000);

      let bestKey: string | null = null;
      let bestOverlap = -1;
      let bestDist = Number.POSITIVE_INFINITY;

      for (const gpx of gpxWithTime) {
        const gStart = gpx.startMs! - toleranceMs;
        const gEnd = gpx.endMs! + toleranceMs;
        const overlap = Math.max(0, Math.min(vEnd, gEnd) - Math.max(vStart, gStart));
        const dist = Math.abs(vStart - gpx.startMs!);
        if (overlap > 0 && (overlap > bestOverlap || (overlap === bestOverlap && dist < bestDist))) {
          bestOverlap = overlap;
          bestDist = dist;
          bestKey = gpx.key;
        }
      }

      if (bestKey) {
        return {
          videoKey: video.key,
          gpxKey: bestKey,
          matchMethod: "timestamp",
        };
      }
    }

    const fallbackKey = nameOrderByVideoKey.get(video.key) ?? null;
    return {
      videoKey: video.key,
      gpxKey: fallbackKey,
      matchMethod: fallbackKey ? "filename_order" : "none",
    };
  });
}
