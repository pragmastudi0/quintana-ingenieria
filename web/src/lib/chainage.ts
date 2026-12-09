export type ChainageDirection = "ascendente" | "descendente";
export type MilestoneMethod = "video_time" | "coordinate";
export type PositionConfidence = "B" | "C" | "none";

export interface BrowserGpsPoint {
  timestampMs: number;
  lat: number;
  lon: number;
  cumDistM: number;
}

export interface ReferenceMilestoneDraft {
  slot: "A" | "B";
  km: number | null;
  method: MilestoneMethod;
  videoTimeSeconds: number | null;
  aheadOffsetMeters: number;
  lat: number | null;
  lon: number | null;
  snapshotDataUrl?: string | null;
  snapshotSha256?: string | null;
  snapshotStoragePath?: string | null;
}

export interface ChainagePreviewResult {
  valid: boolean;
  mode: "single_milestone" | "two_milestones";
  correctionFactor: number;
  dAMeters: number | null;
  dBMeters: number | null;
  milestoneACoords: { lat: number; lon: number } | null;
  milestoneBCoords: { lat: number; lon: number } | null;
  suggestedOffsetSeconds: number | null;
  warnings: string[];
  error: string | null;
}

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function formatChainageKmPlusM(km: number | null | undefined): string {
  if (km === null || km === undefined || Number.isNaN(km)) {
    return "Sin progresiva";
  }
  const totalM = Math.round(km * 1000);
  const sign = totalM < 0 ? "-" : "";
  const absM = Math.abs(totalM);
  const kmInt = Math.floor(absM / 1000);
  const remM = absM % 1000;
  return `km ${sign}${kmInt}+${String(remM).padStart(3, "0")}`;
}

export function parseMmssSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned.includes(":")) return null;
  const parts = cleaned.split(":");
  if (parts.length !== 2) return null;
  const mm = Number.parseInt(parts[0].trim(), 10);
  const ss = Number.parseFloat(parts[1].trim());
  if (!Number.isInteger(mm) || Number.isNaN(ss) || mm < 0 || ss < 0 || ss >= 60) {
    return null;
  }
  return Number((mm * 60 + ss).toFixed(3));
}

export function formatMmssSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) {
    return "";
  }
  const safe = Math.max(0, seconds);
  const mm = Math.floor(safe / 60);
  const rem = safe - mm * 60;
  if (Math.abs(rem - Math.round(rem)) < 0.05) {
    return `${String(mm).padStart(2, "0")}:${String(Math.round(rem)).padStart(2, "0")}`;
  }
  const ssStr = rem.toFixed(1).padStart(4, "0");
  return `${String(mm).padStart(2, "0")}:${ssStr}`;
}

export function parseGpxText(gpxXml: string): BrowserGpsPoint[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxXml, "application/xml");
  const trkpts = Array.from(doc.querySelectorAll("trkpt"));
  const rawPts: Array<{ timestampMs: number; lat: number; lon: number }> = [];

  for (const pt of trkpts) {
    const lat = Number.parseFloat(pt.getAttribute("lat") ?? "");
    const lon = Number.parseFloat(pt.getAttribute("lon") ?? "");
    const timeText = pt.querySelector("time")?.textContent?.trim() ?? "";
    const ts = Date.parse(timeText);
    if (!Number.isNaN(lat) && !Number.isNaN(lon) && !Number.isNaN(ts)) {
      rawPts.push({ timestampMs: ts, lat, lon });
    }
  }

  rawPts.sort((a, b) => a.timestampMs - b.timestampMs);
  const deduped: BrowserGpsPoint[] = [];
  let cum = 0;
  for (const pt of rawPts) {
    if (deduped.length > 0) {
      const prev = deduped[deduped.length - 1];
      if (pt.timestampMs <= prev.timestampMs) continue;
      cum += haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
    }
    deduped.push({
      timestampMs: pt.timestampMs,
      lat: pt.lat,
      lon: pt.lon,
      cumDistM: cum,
    });
  }
  return deduped;
}

export function sampleTrackAtTime(
  points: BrowserGpsPoint[],
  targetTimestampMs: number,
  maxGapSeconds = 10,
): { cumDistM: number; lat: number; lon: number } | null {
  if (points.length < 2) return null;
  const maxGapMs = maxGapSeconds * 1000;
  const first = points[0];
  const last = points[points.length - 1];
  if (
    targetTimestampMs < first.timestampMs - maxGapMs ||
    targetTimestampMs > last.timestampMs + maxGapMs
  ) {
    return null;
  }
  if (targetTimestampMs <= first.timestampMs) {
    return { cumDistM: first.cumDistM, lat: first.lat, lon: first.lon };
  }
  if (targetTimestampMs >= last.timestampMs) {
    return { cumDistM: last.cumDistM, lat: last.lat, lon: last.lon };
  }

  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timestampMs <= targetTimestampMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const p0 = points[lo];
  const p1 = points[hi];
  const dt = p1.timestampMs - p0.timestampMs;
  if (dt > maxGapMs) {
    const nearestGap = Math.min(
      Math.abs(targetTimestampMs - p0.timestampMs),
      Math.abs(p1.timestampMs - targetTimestampMs),
    );
    if (nearestGap > maxGapMs) return null;
  }
  const ratio = dt <= 0 ? 0 : (targetTimestampMs - p0.timestampMs) / dt;
  return {
    cumDistM: p0.cumDistM + ratio * (p1.cumDistM - p0.cumDistM),
    lat: p0.lat + ratio * (p1.lat - p0.lat),
    lon: p0.lon + ratio * (p1.lon - p0.lon),
  };
}

export function projectCoordinateOnTrack(
  points: BrowserGpsPoint[],
  lat: number,
  lon: number,
): { cumDistM: number; perpDistM: number } {
  if (points.length === 0) return { cumDistM: 0, perpDistM: 0 };
  if (points.length === 1) {
    return {
      cumDistM: 0,
      perpDistM: haversineMeters(lat, lon, points[0].lat, points[0].lon),
    };
  }
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const mPerDegLat = 111_320;
  const mPerDegLon = 111_320 * cosLat;
  const xy = (pLat: number, pLon: number): [number, number] => [
    (pLon - lon) * mPerDegLon,
    (pLat - lat) * mPerDegLat,
  ];

  let bestPerp = Number.POSITIVE_INFINITY;
  let bestCum = 0;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const [ax, ay] = xy(a.lat, a.lon);
    const [bx, by] = xy(b.lat, b.lon);
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq <= 1e-12 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    const px = ax + t * dx;
    const py = ay + t * dy;
    const perp = Math.hypot(px, py);
    if (perp < bestPerp) {
      bestPerp = perp;
      bestCum = a.cumDistM + t * (b.cumDistM - a.cumDistM);
    }
  }
  return { cumDistM: bestCum, perpDistM: bestPerp };
}

export function suggestOffsetForTwoMilestones(
  points: BrowserGpsPoint[],
  mA: ReferenceMilestoneDraft,
  mB: ReferenceMilestoneDraft,
  videoOriginTimestampMs: number,
  currentOffsetSeconds: number,
  maxGapSeconds = 10,
): number | null {
  if (
    points.length < 2 ||
    mA.method !== "video_time" ||
    mB.method !== "video_time" ||
    mA.videoTimeSeconds === null ||
    mB.videoTimeSeconds === null ||
    mA.km === null ||
    mB.km === null
  ) {
    return null;
  }
  const dkm = Math.abs(mB.km - mA.km);
  if (dkm <= 1e-4) return null;

  const evalErr = (offS: number): number | null => {
    const sa = sampleTrackAtTime(
      points,
      videoOriginTimestampMs + (mA.videoTimeSeconds! + offS) * 1000,
      maxGapSeconds,
    );
    const sb = sampleTrackAtTime(
      points,
      videoOriginTimestampMs + (mB.videoTimeSeconds! + offS) * 1000,
      maxGapSeconds,
    );
    if (!sa || !sb) return null;
    const da = sa.cumDistM + (mA.aheadOffsetMeters || 0);
    const db = sb.cumDistM + (mB.aheadOffsetMeters || 0);
    const ddKm = Math.abs(db - da) / 1000;
    if (ddKm < 0.05) return null;
    return Math.abs(dkm / ddKm - 1.0);
  };

  const currErr = evalErr(currentOffsetSeconds);
  let bestOff = currentOffsetSeconds;
  let bestErr = currErr ?? Number.POSITIVE_INFINITY;

  for (let delta = -120; delta <= 120; delta++) {
    const cand = currentOffsetSeconds + delta;
    const err = evalErr(cand);
    if (err !== null && err < bestErr) {
      bestErr = err;
      bestOff = cand;
    }
  }
  if (!Number.isFinite(bestErr)) return null;

  const center = bestOff;
  for (let tenths = -20; tenths <= 20; tenths++) {
    const cand = Number((center + tenths * 0.1).toFixed(1));
    const err = evalErr(cand);
    if (err !== null && err < bestErr) {
      bestErr = err;
      bestOff = cand;
    }
  }

  if (Math.abs(bestOff - currentOffsetSeconds) < 0.5) return null;
  if (currErr !== null && bestErr + 0.005 >= currErr) return null;
  return Number(bestOff.toFixed(1));
}

export function previewChainageCalibration(params: {
  points: BrowserGpsPoint[];
  direction: ChainageDirection;
  milestoneA: ReferenceMilestoneDraft;
  milestoneB?: ReferenceMilestoneDraft | null;
  videoOriginTimestampMs: number | null;
  gpsOffsetSeconds: number;
  syncAssumedStart?: boolean;
  factorTolerance?: number;
}): ChainagePreviewResult {
  const {
    points,
    direction,
    milestoneA,
    milestoneB,
    videoOriginTimestampMs,
    gpsOffsetSeconds,
    syncAssumedStart = false,
    factorTolerance = 0.05,
  } = params;

  const useB = Boolean(milestoneB && milestoneB.km !== null);
  const mode: "single_milestone" | "two_milestones" = useB
    ? "two_milestones"
    : "single_milestone";

  if (milestoneA.km === null || Number.isNaN(milestoneA.km)) {
    return {
      valid: false,
      mode,
      correctionFactor: 1,
      dAMeters: null,
      dBMeters: null,
      milestoneACoords: null,
      milestoneBCoords: null,
      suggestedOffsetSeconds: null,
      warnings: [],
      error: "Ingresá el kilómetro del Mojón A.",
    };
  }

  if (points.length < 2) {
    return {
      valid: true,
      mode,
      correctionFactor: 1,
      dAMeters: null,
      dBMeters: null,
      milestoneACoords: null,
      milestoneBCoords: null,
      suggestedOffsetSeconds: null,
      warnings: [
        "Todavía no hay puntos GPX cargados; el factor f se calculará al procesar el relevamiento.",
      ],
      error: null,
    };
  }

  const originMs = videoOriginTimestampMs ?? points[0].timestampMs;
  const resolveOne = (
    m: ReferenceMilestoneDraft,
  ):
    | { ok: true; dM: number; lat: number; lon: number }
    | { ok: false; err: string } => {
    if (m.method === "video_time") {
      if (m.videoTimeSeconds === null || m.videoTimeSeconds < 0) {
        return { ok: false, err: `Indicá el instante mm:ss del Mojón ${m.slot}.` };
      }
      const s = sampleTrackAtTime(
        points,
        originMs + (m.videoTimeSeconds + gpsOffsetSeconds) * 1000,
      );
      if (!s) {
        return {
          ok: false,
          err: `El instante del Mojón ${m.slot} cae en un tramo sin GPS; elegí otro instante.`,
        };
      }
      return {
        ok: true,
        dM: s.cumDistM + (m.aheadOffsetMeters || 0),
        lat: s.lat,
        lon: s.lon,
      };
    }
    if (m.lat === null || m.lon === null) {
      return {
        ok: false,
        err: `Ingresá latitud y longitud para el Mojón ${m.slot}.`,
      };
    }
    const proj = projectCoordinateOnTrack(points, m.lat, m.lon);
    if (proj.perpDistM > 500) {
      return {
        ok: false,
        err: `La coordenada del Mojón ${m.slot} queda a ${proj.perpDistM.toFixed(0)} m del GPX.`,
      };
    }
    return {
      ok: true,
      dM: proj.cumDistM + (m.aheadOffsetMeters || 0),
      lat: m.lat,
      lon: m.lon,
    };
  };

  const resA = resolveOne(milestoneA);
  if (!resA.ok) {
    return {
      valid: false,
      mode,
      correctionFactor: 1,
      dAMeters: null,
      dBMeters: null,
      milestoneACoords: null,
      milestoneBCoords: null,
      suggestedOffsetSeconds: null,
      warnings: [],
      error: resA.err,
    };
  }

  const warnings: string[] = [];
  if (syncAssumedStart) {
    warnings.push(
      "El video no incluye hora de grabación; la sincronización con el GPX es supuesta (confianza C).",
    );
  }

  if (!useB || !milestoneB || milestoneB.km === null) {
    return {
      valid: true,
      mode: "single_milestone",
      correctionFactor: 1,
      dAMeters: Number(resA.dM.toFixed(2)),
      dBMeters: null,
      milestoneACoords: { lat: resA.lat, lon: resA.lon },
      milestoneBCoords: null,
      suggestedOffsetSeconds: null,
      warnings,
      error: null,
    };
  }

  const resB = resolveOne(milestoneB);
  if (!resB.ok) {
    return {
      valid: false,
      mode: "two_milestones",
      correctionFactor: 1,
      dAMeters: Number(resA.dM.toFixed(2)),
      dBMeters: null,
      milestoneACoords: { lat: resA.lat, lon: resA.lon },
      milestoneBCoords: null,
      suggestedOffsetSeconds: null,
      warnings,
      error: resB.err,
    };
  }

  const ddM = Math.abs(resB.dM - resA.dM);
  const dkm = Math.abs(milestoneB.km - milestoneA.km);
  if (ddM < 1 || dkm <= 1e-6) {
    return {
      valid: false,
      mode: "two_milestones",
      correctionFactor: 1,
      dAMeters: Number(resA.dM.toFixed(2)),
      dBMeters: Number(resB.dM.toFixed(2)),
      milestoneACoords: { lat: resA.lat, lon: resA.lon },
      milestoneBCoords: { lat: resB.lat, lon: resB.lon },
      suggestedOffsetSeconds: null,
      warnings,
      error: "Los mojones A y B deben estar en puntos y km distintos.",
    };
  }

  const f = dkm / (ddM / 1000);
  if (ddM < 200) {
    warnings.push(
      `Los mojones están a ${ddM.toFixed(0)} m (< 200 m); la calibración puede tener baja precisión.`,
    );
  }
  if (f < 1 - factorTolerance || f > 1 + factorTolerance) {
    warnings.push(
      `Revisá los mojones: la distancia GPS no coincide con la diferencia de km (f = ${f.toFixed(4)}).`,
    );
  }

  const s = direction === "ascendente" ? 1 : -1;
  const deltaKm = milestoneB.km - milestoneA.km;
  const deltaD = resB.dM - resA.dM;
  if (deltaKm * deltaD * s <= 0) {
    warnings.push(
      `El sentido «${direction}» no coincide con el orden de los mojones (km ${milestoneA.km} → km ${milestoneB.km}).`,
    );
  }

  const suggested = suggestOffsetForTwoMilestones(
    points,
    milestoneA,
    milestoneB,
    originMs,
    gpsOffsetSeconds,
  );

  return {
    valid: true,
    mode: "two_milestones",
    correctionFactor: Number(f.toFixed(6)),
    dAMeters: Number(resA.dM.toFixed(2)),
    dBMeters: Number(resB.dM.toFixed(2)),
    milestoneACoords: { lat: resA.lat, lon: resA.lon },
    milestoneBCoords: { lat: resB.lat, lon: resB.lon },
    suggestedOffsetSeconds: suggested,
    warnings,
    error: null,
  };
}

export function evaluateChainageFromPoints(params: {
  points: BrowserGpsPoint[];
  targetTimestampMs: number;
  direction: ChainageDirection;
  kmA: number;
  dAMeters: number;
  dBMeters: number | null;
  correctionFactor: number;
  mode: "single_milestone" | "two_milestones";
  syncAssumedStart?: boolean;
  maxGapSeconds?: number;
}): {
  chainageKm: number | null;
  confidence: PositionConfidence;
  lat: number | null;
  lon: number | null;
} {
  const s = sampleTrackAtTime(
    params.points,
    params.targetTimestampMs,
    params.maxGapSeconds ?? 10,
  );
  if (!s) {
    return { chainageKm: null, confidence: "none", lat: null, lon: null };
  }
  const sign = params.direction === "ascendente" ? 1 : -1;
  const kmVal =
    params.kmA +
    sign * params.correctionFactor * ((s.cumDistM - params.dAMeters) / 1000);
  let confidence: PositionConfidence = "C";
  if (
    params.mode === "two_milestones" &&
    params.dBMeters !== null &&
    !params.syncAssumedStart
  ) {
    const lo = Math.min(params.dAMeters, params.dBMeters) - 1e-6;
    const hi = Math.max(params.dAMeters, params.dBMeters) + 1e-6;
    confidence = s.cumDistM >= lo && s.cumDistM <= hi ? "B" : "C";
  }
  return {
    chainageKm: Number(kmVal.toFixed(3)),
    confidence,
    lat: s.lat,
    lon: s.lon,
  };
}
