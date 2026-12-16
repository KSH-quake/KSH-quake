// Mexico's Servicio Sismologico Nacional (SSN, UNAM). Only SSN catalog rows are read here.
// The catalog CSV (http://www2.ssn.unam.mx:8080/catalogo/) has this verified header:
//   Fecha,Hora,Magnitud,Latitud,Longitud,Profundidad,"Referencia de localizacion","Fecha UTC","Hora UTC","Estatus"
// Fecha/Hora are Mexico central time; the UTC columns are used so the time is unambiguous.
// There is no documented API; the catalog page and its rows file (see below) are what the website itself loads.
import type { EarthquakeReport } from './types.ts';

export const splitCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { current += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { cells.push(current); current = ''; }
    else current += char;
  }
  cells.push(current);
  return cells.map(cell => cell.trim());
};

const normalize = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// The catalog page itself loads a "<id>_rows.json" file (verified sample): items carry datetimeutc
// ("2026-12-01  &nbsp; 06:03:11"), location.value, latitude, longitude, depth.value, magnitude.value.
export const parseSsnRowsJson = (text: string): EarthquakeReport[] => {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('SSN rows JSON is not a list');
  const reports: EarthquakeReport[] = [];
  rows.forEach((row: any) => {
    const stamp = /(\d{4}-\d{2}-\d{2})\D+(\d{2}:\d{2}:\d{2})/.exec(String(row?.datetimeutc ?? ''));
    const lat = Number(row?.latitude);
    const lng = Number(row?.longitude);
    if (!stamp || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const timeMs = Date.parse(`${stamp[1]}T${stamp[2]}Z`);
    if (!Number.isFinite(timeMs)) return;
    const magnitude = Number(row?.magnitude?.value);
    const depth = Number(row?.depth?.value); // depth.options.sortValue is only a sort key, not the depth
    reports.push({
      id: `SSN_${stamp[1]}T${stamp[2]}_${lat}_${lng}`,
      source: 'SSN', time: new Date(timeMs).toISOString(), timeMs, lat, lng,
      mag: row?.magnitude?.value !== '' && row?.magnitude?.value != null && Number.isFinite(magnitude) ? magnitude : null,
      depth: row?.depth?.value !== '' && row?.depth?.value != null && Number.isFinite(depth) ? Math.abs(depth) : null,
      rawIntensity: null,
      place: String(row?.location?.value || 'México').trim(),
      collectedAt: new Date().toISOString()
    });
  });
  return reports.sort((left, right) => right.timeMs - left.timeMs);
};

export const parseSsnCatalogCsv = (text: string): EarthquakeReport[] => {
  if (text.replace(/^﻿/, '').trimStart().startsWith('[')) return parseSsnRowsJson(text);
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(line => line.trim() !== '');
  const headerIndex = lines.findIndex(line => normalize(line).startsWith('fecha,') && normalize(line).includes('magnitud'));
  if (headerIndex < 0) throw new Error('SSN catalog header not found');
  const header = splitCsvLine(lines[headerIndex]).map(normalize);
  const column = (name: string) => header.findIndex(value => value === name);
  const at = {
    magnitude: column('magnitud'), lat: column('latitud'), lng: column('longitud'), depth: column('profundidad'),
    place: column('referencia de localizacion'), date: column('fecha utc'), time: column('hora utc')
  };
  if (Object.values(at).some(value => value < 0)) throw new Error('SSN catalog columns changed');

  const reports: EarthquakeReport[] = [];
  lines.slice(headerIndex + 1).forEach(line => {
    const cells = splitCsvLine(line);
    const iso = `${cells[at.date]}T${cells[at.time]}Z`;
    const timeMs = Date.parse(iso);
    const lat = Number(cells[at.lat]);
    const lng = Number(cells[at.lng]);
    if (!Number.isFinite(timeMs) || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const magnitude = Number(cells[at.magnitude]); // "no calculable" -> NaN -> unknown magnitude
    const depth = Number(cells[at.depth]);
    reports.push({
      id: `SSN_${cells[at.date]}T${cells[at.time]}_${lat}_${lng}`,
      source: 'SSN', time: new Date(timeMs).toISOString(), timeMs, lat, lng,
      mag: Number.isFinite(magnitude) && cells[at.magnitude] !== '' ? magnitude : null,
      depth: Number.isFinite(depth) && cells[at.depth] !== '' ? Math.abs(depth) : null,
      rawIntensity: null,
      place: (cells[at.place] || 'México').trim(),
      collectedAt: new Date().toISOString()
    });
  });
  return reports.sort((left, right) => right.timeMs - left.timeMs);
};

// The catalog page embeds the name of a freshly generated rows file in its script, e.g.
//   rows: $.get("http://www2.ssn.unam.mx:8080/catalogo/json/20261215051247OJWNN_rows.json")
// The name changes on every page load, so it is read from the page instead of being configured.
// The default view of that file is the current month up to now, oldest first.
export const SSN_PAGE_URL = 'http://www2.ssn.unam.mx:8080/catalogo/';

// The name is 14 digits (date and time) plus random letters. Matching it alone, rather than the surrounding
// path, also works when the script builds the URL by concatenation ('json/' + '2026..._rows.json').
export const findSsnRowsName = (html: string): string | null => /(\d{8,}[A-Za-z0-9]*_rows\.json)/.exec(html)?.[1] ?? null;

let configuredUrl = SSN_PAGE_URL;
export const configureSsn = (pageUrl: string | undefined) => { configuredUrl = (pageUrl || '').trim() || SSN_PAGE_URL; };
export const ssnPageUrl = (): string => configuredUrl;

// fetchText(url, latin1): the catalog page is ISO-8859-1, the rows file is UTF-8.
export const fetchSsn = async (fetchText: (url: string, latin1: boolean, validate?: (text: string) => boolean) => Promise<string>): Promise<EarthquakeReport[]> => {
  // validate: a proxy or error page that lacks the file name makes fetchText try the next route.
  const name = findSsnRowsName(await fetchText(configuredUrl, true, text => findSsnRowsName(text) !== null));
  if (!name) throw new Error('SSN rows file name not found in the catalog page');
  return parseSsnCatalogCsv(await fetchText(new URL(`json/${name}`, configuredUrl).toString(), false)).slice(0, 100);
};
