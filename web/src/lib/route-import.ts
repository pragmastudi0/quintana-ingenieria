export interface GeoJsonLineString {
  type: "LineString";
  coordinates: [number, number][];
}

export interface ParsedMilestoneRow {
  km: number;
  lat: number;
  lon: number;
  label: string | null;
}

function normalizeLonLat(coord: unknown): [number, number] | null {
  if (!Array.isArray(coord) || coord.length < 2) return null;
  const lon = Number(coord[0]);
  const lat = Number(coord[1]);
  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return [lon, lat];
}

function extractLineStringCoordinates(geometry: unknown): [number, number][] {
  if (!geometry || typeof geometry !== "object") return [];
  const obj = geometry as { type?: unknown; coordinates?: unknown };
  if (obj.type === "LineString" && Array.isArray(obj.coordinates)) {
    return obj.coordinates
      .map(normalizeLonLat)
      .filter((c): c is [number, number] => c !== null);
  }
  if (obj.type === "MultiLineString" && Array.isArray(obj.coordinates)) {
    const merged: [number, number][] = [];
    for (const part of obj.coordinates) {
      if (Array.isArray(part)) {
        for (const coord of part) {
          const norm = normalizeLonLat(coord);
          if (norm) merged.push(norm);
        }
      }
    }
    return merged;
  }
  return [];
}

function parseGeoJsonAxis(content: string): GeoJsonLineString {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("El archivo GeoJSON no contiene JSON válido");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("El GeoJSON está vacío o es inválido");
  }

  const root = parsed as {
    type?: unknown;
    geometry?: unknown;
    features?: Array<{ geometry?: unknown }>;
  };

  let coords: [number, number][] = [];
  if (root.type === "Feature") {
    coords = extractLineStringCoordinates(root.geometry);
  } else if (root.type === "FeatureCollection" && Array.isArray(root.features)) {
    for (const feat of root.features) {
      const part = extractLineStringCoordinates(feat?.geometry);
      if (part.length > 0) {
        coords.push(...part);
      }
    }
  } else {
    coords = extractLineStringCoordinates(root);
  }

  if (coords.length < 2) {
    throw new Error(
      "El GeoJSON debe incluir una geometría LineString o MultiLineString con al menos 2 coordenadas",
    );
  }
  return { type: "LineString", coordinates: coords };
}

function parseKmlAxis(content: string): GeoJsonLineString {
  const coords: [number, number][] = [];
  const matches = content.matchAll(
    /<(?:[a-zA-Z0-9_]+:)?coordinates[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?coordinates>/gi,
  );
  for (const match of matches) {
    const tokens = match[1].trim().split(/\s+/);
    if (tokens.length < 2) continue;
    for (const tok of tokens) {
      const parts = tok.split(",");
      if (parts.length < 2) continue;
      const norm = normalizeLonLat([Number(parts[0]), Number(parts[1])]);
      if (norm) coords.push(norm);
    }
    if (coords.length >= 2) break;
  }
  if (coords.length < 2) {
    throw new Error(
      "El archivo KML debe contener un bloque <coordinates> con al menos 2 puntos",
    );
  }
  return { type: "LineString", coordinates: coords };
}

function parseGpxAxis(content: string): GeoJsonLineString {
  const coords: [number, number][] = [];
  const ptRegex = /<(?:trkpt|rtept)\b([^>]*)>/gi;
  for (const match of content.matchAll(ptRegex)) {
    const attrs = match[1];
    const latMatch = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
    const lonMatch = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
    if (!latMatch || !lonMatch) continue;
    const norm = normalizeLonLat([Number(lonMatch[1]), Number(latMatch[1])]);
    if (norm) coords.push(norm);
  }
  if (coords.length < 2) {
    throw new Error(
      "El archivo GPX debe contener al menos 2 puntos <trkpt> o <rtept> válidos",
    );
  }
  return { type: "LineString", coordinates: coords };
}

export function parseRouteAxisFile(
  filename: string,
  content: string,
): GeoJsonLineString {
  const lower = filename.trim().toLowerCase();
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error("El archivo de eje está vacío");
  }

  if (lower.endsWith(".geojson") || lower.endsWith(".json") || trimmed.startsWith("{")) {
    return parseGeoJsonAxis(trimmed);
  }
  if (lower.endsWith(".kml") || /<kml\b/i.test(trimmed) || /<coordinates>/i.test(trimmed)) {
    return parseKmlAxis(trimmed);
  }
  if (lower.endsWith(".gpx") || /<gpx\b/i.test(trimmed) || /<(?:trkpt|rtept)\b/i.test(trimmed)) {
    return parseGpxAxis(trimmed);
  }
  throw new Error(
    "Formato no soportado. Cargá un archivo GeoJSON (.geojson/.json), KML (.kml) o GPX (.gpx).",
  );
}

export function parseMilestonesCsv(content: string): ParsedMilestoneRow[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new Error("El archivo CSV de mojones está vacío");
  }

  const firstParts = lines[0].split(/[;,]/).map((s) => s.trim().toLowerCase());
  const hasHeader = firstParts.some(
    (col) => col.includes("km") || col.includes("lat") || col.includes("progresiva"),
  );
  const startIndex = hasHeader ? 1 : 0;

  let kmCol = 0;
  let latCol = 1;
  let lonCol = 2;
  let labelCol = 3;

  if (hasHeader) {
    const foundKm = firstParts.findIndex((c) => c.includes("km") || c.includes("progresiva"));
    const foundLat = firstParts.findIndex((c) => c.includes("lat"));
    const foundLon = firstParts.findIndex((c) => c.includes("lon") || c.includes("lng"));
    const foundLabel = firstParts.findIndex(
      (c) => c.includes("label") || c.includes("nombre") || c.includes("desc"),
    );
    if (foundKm >= 0) kmCol = foundKm;
    if (foundLat >= 0) latCol = foundLat;
    if (foundLon >= 0) lonCol = foundLon;
    if (foundLabel >= 0) labelCol = foundLabel;
  }

  const rows: ParsedMilestoneRow[] = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    const cols = lines[i].split(/[;,]/).map((s) => s.trim().replace(/^"|"$/g, ""));
    const km = Number(cols[kmCol]);
    const lat = Number(cols[latCol]);
    const lon = Number(cols[lonCol]);
    const label = cols[labelCol] ? cols[labelCol] : null;

    if (
      !Number.isFinite(km) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      throw new Error(
        `Fila ${i + 1} inválida en CSV de mojones (esperado: km,lat,lon[,label])`,
      );
    }
    rows.push({
      km: Number(km.toFixed(3)),
      lat,
      lon,
      label,
    });
  }

  if (rows.length === 0) {
    throw new Error("No se encontraron filas de mojones en el CSV");
  }
  return rows;
}
