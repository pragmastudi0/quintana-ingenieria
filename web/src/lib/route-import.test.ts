import { describe, expect, it } from "vitest";
import { parseMilestonesCsv, parseRouteAxisFile } from "./route-import";

describe("parseRouteAxisFile", () => {
  it("parsea GeoJSON FeatureCollection y concatenación de LineString", () => {
    const geojson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              [-64.18, -31.42],
              [-64.18, -31.41],
            ],
          },
        },
      ],
    });
    const parsed = parseRouteAxisFile("rp34.geojson", geojson);
    expect(parsed.type).toBe("LineString");
    expect(parsed.coordinates).toEqual([
      [-64.18, -31.42],
      [-64.18, -31.41],
    ]);
  });

  it("parsea KML con coordenadas 3D", () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
      <kml xmlns="http://www.opengis.net/kml/2.2">
        <Document><Placemark><LineString>
          <coordinates>-64.188,-31.420,400 -64.187,-31.415,405 -64.186,-31.410,410</coordinates>
        </LineString></Placemark></Document>
      </kml>`;
    const parsed = parseRouteAxisFile("eje.kml", kml);
    expect(parsed.coordinates).toHaveLength(3);
    expect(parsed.coordinates[0]).toEqual([-64.188, -31.42]);
  });

  it("parsea GPX con trkpt", () => {
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1">
        <trk><trkseg>
          <trkpt lat="-31.4201" lon="-64.1888"></trkpt>
          <trkpt lat="-31.4101" lon="-64.1888"></trkpt>
        </trkseg></trk>
      </gpx>`;
    const parsed = parseRouteAxisFile("traza.gpx", gpx);
    expect(parsed.coordinates).toEqual([
      [-64.1888, -31.4201],
      [-64.1888, -31.4101],
    ]);
  });

  it("rechaza archivos inválidos o con menos de 2 puntos", () => {
    expect(() =>
      parseRouteAxisFile(
        "unico.geojson",
        JSON.stringify({ type: "LineString", coordinates: [[-64.1, -31.4]] }),
      ),
    ).toThrow();
  });
});

describe("parseMilestonesCsv", () => {
  it("parsea CSV con encabezados y punto y coma o coma", () => {
    const csv = [
      "km;lat;lon;label",
      "10.5;-31.4200;-64.1880;Mojón 10.5",
      "12.0;-31.4100;-64.1880;Mojón 12",
    ].join("\n");
    const rows = parseMilestonesCsv(csv);
    expect(rows).toEqual([
      { km: 10.5, lat: -31.42, lon: -64.188, label: "Mojón 10.5" },
      { km: 12, lat: -31.41, lon: -64.188, label: "Mojón 12" },
    ]);
  });

  it("rechaza coordenadas fuera de rango", () => {
    expect(() => parseMilestonesCsv("10,-95,-64,Mal")).toThrow();
  });
});
