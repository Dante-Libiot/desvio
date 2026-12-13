/// <reference lib="webworker" />
// Ruteo de Desvío en el navegador: Dijkstra sobre el grafo del Gran Santiago.
// Mismo modelo que el informe: mínimo tiempo sin arcos críticos
// (max(P_vial, P_delito) > 1 - q), salvo el primer y el último arco.

import type { LonLat, Metrics, QSummary, RouteResult } from "../lib/types";

interface Grafo {
  N: number;
  E: number;
  lon: Float32Array;
  lat: Float32Array;
  off: Uint32Array;
  src: Uint32Array;
  dst: Uint32Array;
  t: Uint16Array; // decisegundos
  riesgo: Uint16Array; // max(pv, pd) * 65535
  pv: Uint16Array;
  pd: Uint16Array;
  sin: Uint16Array;
  del: Uint16Array; // eventos * 10
  len: Uint16Array;
  gIni: Uint32Array; // índice del primer punto intermedio de cada arco
  ng: Uint8Array;
  gpts: Float32Array;
}

let G: Grafo | null = null;
let idxOSM: Map<number, number> | null = null; // id OSM -> índice de nodo
let celda: Map<number, number[]> | null = null;
const CELDA = 0.004;
let RADIO_ACCESO = 150; // m: entorno de la parada cuyo riesgo no se puede evitar

function parsear(buf: ArrayBuffer): Grafo {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "DSV1") throw new Error("grafo.bin no tiene el formato esperado");
  const N = dv.getUint32(4, true);
  const E = dv.getUint32(8, true);
  let p = 12;
  const tomar = <T>(Ctor: new (b: ArrayBuffer) => T, n: number, bytes: number): T => {
    const out = new Ctor(buf.slice(p, p + n * bytes));
    p += n * bytes;
    return out;
  };
  const lon = tomar(Float32Array, N, 4);
  const lat = tomar(Float32Array, N, 4);
  const off = tomar(Uint32Array, N + 1, 4);
  const dst = tomar(Uint32Array, E, 4);
  const t = tomar(Uint16Array, E, 2);
  const pv = tomar(Uint16Array, E, 2);
  const pd = tomar(Uint16Array, E, 2);
  const sin = tomar(Uint16Array, E, 2);
  const del = tomar(Uint16Array, E, 2);
  const len = tomar(Uint16Array, E, 2);
  const ng = tomar(Uint8Array, E, 1);
  let total = 0;
  const gIni = new Uint32Array(E);
  for (let e = 0; e < E; e++) {
    gIni[e] = total;
    total += ng[e];
  }
  const gpts = tomar(Float32Array, total * 2, 4);
  const src = new Uint32Array(E);
  const riesgo = new Uint16Array(E);
  for (let u = 0; u < N; u++) for (let e = off[u]; e < off[u + 1]; e++) src[e] = u;
  for (let e = 0; e < E; e++) riesgo[e] = Math.max(pv[e], pd[e]);
  return { N, E, lon, lat, off, src, dst, t, riesgo, pv, pd, sin, del, len, gIni, ng, gpts };
}

function indexar(g: Grafo) {
  const m = new Map<number, number[]>();
  for (let i = 0; i < g.N; i++) {
    const k = clave(Math.floor(g.lon[i] / CELDA), Math.floor(g.lat[i] / CELDA));
    let l = m.get(k);
    if (!l) m.set(k, (l = []));
    l.push(i);
  }
  return m;
}

function clave(cx: number, cy: number) {
  return (cx + 100000) * 200000 + (cy + 100000);
}

const MAX_AJUSTE = 1500; // m: más lejos que esto la parada queda fuera de la red

/** Nodo de la red más cercano a (lon, lat), o -1 si no hay ninguno a menos de MAX_AJUSTE. */
function cercano(lon: number, lat: number): number {
  const g = G!;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return -1;
  const c = Math.cos((lat * Math.PI) / 180);
  const cx = Math.floor(lon / CELDA), cy = Math.floor(lat / CELDA);
  const rMax = Math.ceil(MAX_AJUSTE / (111320 * CELDA * c)) + 1;
  let mejor = -1, md = Infinity;
  for (let r = 0; r <= rMax; r++) {
    // todo nodo del anillo r está al menos a (r - 1) celdas: si eso ya supera al mejor, se termina
    if (mejor >= 0 && (r - 1) * CELDA * c > Math.sqrt(md)) break;
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const l = celda!.get(clave(cx + dx, cy + dy));
        if (!l) continue;
        for (const i of l) {
          const ddx = (g.lon[i] - lon) * c, ddy = g.lat[i] - lat;
          const d = ddx * ddx + ddy * ddy;
          if (d < md) { md = d; mejor = i; }
        }
      }
  }
  return mejor >= 0 && Math.sqrt(md) * 111320 <= MAX_AJUSTE ? mejor : -1;
}

const FUERA = "Ese punto está fuera del área de Desvío: no hay calles del Gran Santiago a menos de 1,5 km.";

/** Marca con `m` los nodos a menos de RADIO_ACCESO metros del nodo n. */
function marcarEntorno(n: number, arr: Uint32Array, m: number) {
  const g = G!;
  const lon = g.lon[n], lat = g.lat[n];
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  const r = Math.ceil(RADIO_ACCESO / (CELDA * ky)) + 1;
  const cx = Math.floor(lon / CELDA), cy = Math.floor(lat / CELDA);
  arr[n] = m;
  for (let dx = -r; dx <= r; dx++)
    for (let dy = -r; dy <= r; dy++) {
      const l = celda!.get(clave(cx + dx, cy + dy));
      if (!l) continue;
      for (const i of l) {
        const ex = (g.lon[i] - lon) * kx, ey = (g.lat[i] - lat) * ky;
        if (ex * ex + ey * ey <= RADIO_ACCESO * RADIO_ACCESO) arr[i] = m;
      }
    }
}

// --- Dijkstra con montículo binario sobre arreglos tipados ---
let dist: Float64Array, prevE: Int32Array, sello: Uint32Array, cerrado: Uint32Array;
let entO: Uint32Array, entZ: Uint32Array;
let marca = 0;
let heapN: Int32Array, heapK: Float64Array, heapLen = 0;

function prepararBuffers(N: number) {
  dist = new Float64Array(N);
  prevE = new Int32Array(N);
  sello = new Uint32Array(N);
  entO = new Uint32Array(N);
  entZ = new Uint32Array(N);
  cerrado = new Uint32Array(N);
  heapN = new Int32Array(N * 4 + 16);
  heapK = new Float64Array(N * 4 + 16);
}

function push(n: number, k: number) {
  if (heapLen >= heapN.length) {
    const nn = new Int32Array(heapN.length * 2); nn.set(heapN); heapN = nn;
    const nk = new Float64Array(heapK.length * 2); nk.set(heapK); heapK = nk;
  }
  let i = heapLen++;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapK[p] <= k) break;
    heapN[i] = heapN[p]; heapK[i] = heapK[p]; i = p;
  }
  heapN[i] = n; heapK[i] = k;
}

function pop(): number {
  const top = heapN[0];
  const n = heapN[--heapLen], k = heapK[heapLen];
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= heapLen) break;
    if (c + 1 < heapLen && heapK[c + 1] < heapK[c]) c++;
    if (heapK[c] >= k) break;
    heapN[i] = heapN[c]; heapK[i] = heapK[c]; i = c;
  }
  heapN[i] = n; heapK[i] = k;
  return top;
}

const PENALIDAD = 1200; // decisegundos (2 min) que "cuesta" cada arco crítico en el respaldo

/** Arcos de la ruta de menor tiempo de o a z sin arcos críticos, o null si no existe.
 *  Con suave = true los arcos críticos se permiten, pero cada uno suma
 *  PENALIDAD al costo: se evita solo si el rodeo cuesta menos de 2 minutos. */
function ruta(o: number, z: number, q: number, suave = false): number[] | null {
  const g = G!;
  const lim = q > 0 ? Math.floor((1 - q) * 65535) : 65535;
  marca++;
  heapLen = 0;
  if (q > 0) { marcarEntorno(o, entO, marca); marcarEntorno(z, entZ, marca); }
  sello[o] = marca; dist[o] = 0; prevE[o] = -1;
  push(o, 0);
  while (heapLen > 0) {
    const kTop = heapK[0];
    const u = pop();
    if (cerrado[u] === marca) continue;
    if (kTop > dist[u]) continue;
    cerrado[u] = marca;
    if (u === z) break;
    const du = dist[u];
    for (let e = g.off[u]; e < g.off[u + 1]; e++) {
      const v = g.dst[e];
      const critico = q > 0 && g.riesgo[e] > lim && entO[u] !== marca && entZ[v] !== marca;
      if (critico && !suave) continue;
      const nd = du + g.t[e] + (critico ? PENALIDAD : 0);
      if (sello[v] !== marca || nd < dist[v]) {
        sello[v] = marca; dist[v] = nd; prevE[v] = e;
        push(v, nd);
      }
    }
  }
  if (sello[z] !== marca || cerrado[z] !== marca) return null;
  const arcos: number[] = [];
  let n = z;
  while (n !== o) { const e = prevE[n]; arcos.push(e); n = G!.src[e]; }
  return arcos.reverse();
}

/** Indicadores de una ruta. Los tramos críticos se cuentan con el umbral del nivel q. */
function medir(arcos: number[], q: number): Metrics {
  const g = G!;
  let t = 0, l = 0, s = 0, d = 0, c = 0;
  const ref = Math.floor((1 - q) * 65535);
  for (const e of arcos) {
    t += g.t[e] / 10; l += g.len[e]; s += g.sin[e];
    d += (g.del[e] / 10) * (g.len[e] / 1000);
    if (g.riesgo[e] > ref) c++;
  }
  return { tiempo: t, largo: l, siniestros: s, delitos: d, criticos: c };
}

function arco(u: number, v: number): number {
  const g = G!;
  let mejor = -1;
  for (let e = g.off[u]; e < g.off[u + 1]; e++) if (g.dst[e] === v && (mejor < 0 || g.t[e] < g.t[mejor])) mejor = e;
  return mejor;
}

/** Recorre con este modelo la ruta de un navegador externo, dada como lista
 *  de ids OSM por tramo. Los nodos que no están en la red simplificada se
 *  omiten; si dos nodos seguidos no tienen arco directo se unen por el camino
 *  más rápido entre ellos. */
function medirNodosOSM(tramos: number[][], q: number): { m: Metrics; cobertura: number } {
  let total = cero(), vistos = 0, conocidos = 0;
  for (const ids of tramos) {
    const seq: number[] = [];
    for (const id of ids) {
      vistos++;
      const n = idxOSM!.get(id);
      if (n === undefined) continue;
      conocidos++;
      if (seq[seq.length - 1] !== n) seq.push(n);
    }
    const arcos: number[] = [];
    for (let i = 0; i + 1 < seq.length; i++) {
      const e = arco(seq[i], seq[i + 1]);
      if (e >= 0) arcos.push(e);
      else { const r = ruta(seq[i], seq[i + 1], 0); if (r) arcos.push(...r); }
    }
    total = sumar(total, medir(arcos, q));
  }
  return { m: total, cobertura: vistos ? conocidos / vistos : 0 };
}

function sumar(a: Metrics, b: Metrics): Metrics {
  return { tiempo: a.tiempo + b.tiempo, largo: a.largo + b.largo, siniestros: a.siniestros + b.siniestros,
    delitos: a.delitos + b.delitos, criticos: a.criticos + b.criticos };
}

const cero = (): Metrics => ({ tiempo: 0, largo: 0, siniestros: 0, delitos: 0, criticos: 0 });

function geometria(arcos: number[]): LonLat[] {
  const g = G!;
  const out: LonLat[] = [];
  arcos.forEach((e, k) => {
    const u = g.src[e], v = g.dst[e];
    if (k === 0) out.push([g.lon[u], g.lat[u]]);
    for (let i = 0; i < g.ng[e]; i++) {
      const j = (g.gIni[e] + i) * 2;
      out.push([g.gpts[j], g.gpts[j + 1]]);
    }
    out.push([g.lon[v], g.lat[v]]);
  });
  return out;
}

function calcular(stops: LonLat[], q: number, qOpciones: number[]): RouteResult {
  const nodos = stops.map(([lo, la]) => cercano(lo, la));
  if (nodos.some((n) => n < 0)) throw new Error(FUERA);
  const qs = Array.from(new Set([q, ...qOpciones])).sort((a, b) => a - b);
  let rapida = cero();
  const porQ = new Map<number, { m: Metrics; sin: number }>(qs.map((x) => [x, { m: cero(), sin: 0 }]));
  const geomRapida: LonLat[][] = [], geomSegura: LonLat[][] = [];
  let sinRuta = 0, validos = 0;
  for (let i = 0; i + 1 < nodos.length; i++) {
    const o = nodos[i], z = nodos[i + 1];
    if (o === z) continue;
    const cr = ruta(o, z, 0);
    if (!cr) { sinRuta++; continue; }
    validos++;
    rapida = sumar(rapida, medir(cr, q));
    geomRapida.push(geometria(cr));
    for (const x of qs) {
      let cs = ruta(o, z, x);
      const acc = porQ.get(x)!;
      if (!cs) { cs = ruta(o, z, x, true) ?? cr; acc.sin++; }
      acc.m = sumar(acc.m, medir(cs, x));
      if (x === q) geomSegura.push(geometria(cs));
    }
  }
  if (validos === 0 && sinRuta === 0) throw new Error("Las paradas quedaron en el mismo punto de la calle. Sepáralas un poco.");
  if (validos === 0) throw new Error("No hay un camino por calles entre esas paradas. Mueve alguna a una calle cercana.");
  const sel = porQ.get(q)!;
  return { sinRuta,
    stops: nodos.map((n) => [G!.lon[n], G!.lat[n]] as LonLat),
    q, rapida, segura: sel.m, sinAlternativa: sel.sin, geomRapida, geomSegura,
    porQ: qOpciones.map((x) => ({ q: x, metrics: porQ.get(x)!.m, sinAlternativa: porQ.get(x)!.sin }) as QSummary),
  };
}

function criticos(q: number) {
  const g = G!;
  const lim = Math.floor((1 - q) * 65535);
  const feats: unknown[] = [];
  for (let e = 0; e < g.E; e++) {
    if (g.riesgo[e] <= lim) continue;
    const u = g.src[e], v = g.dst[e];
    if (u > v) {
      // si existe el arco inverso, ya se dibujó desde el otro lado
      let hay = false;
      for (let f = g.off[v]; f < g.off[v + 1]; f++) if (g.dst[f] === u) { hay = true; break; }
      if (hay) continue;
    }
    const vial = g.pv[e] > lim, delito = g.pd[e] > lim;
    feats.push({ type: "Feature", properties: { tipo: vial && delito ? "ambos" : vial ? "vial" : "delito" },
      geometry: { type: "LineString", coordinates: geometria([e]) } });
  }
  return { type: "FeatureCollection", features: feats };
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, tipo } = ev.data;
  try {
    if (tipo === "init") {
      const r = await fetch(ev.data.url);
      if (!r.ok) throw new Error(`No se pudo cargar la red vial (${r.status})`);
      G = parsear(await r.arrayBuffer());
      if (typeof ev.data.radio === "number") RADIO_ACCESO = ev.data.radio;
      celda = indexar(G);
      prepararBuffers(G.N);
      if (ev.data.urlNodos) {
        try {
          const rn = await fetch(ev.data.urlNodos);
          if (rn.ok) {
            const bn = await rn.arrayBuffer();
            const n = new DataView(bn).getUint32(4, true);
            const ids = new Float64Array(bn.slice(8, 8 + n * 8));
            idxOSM = new Map();
            for (let i = 0; i < n; i++) idxOSM.set(ids[i], i);
          }
        } catch { idxOSM = null; }
      }
      self.postMessage({ id, ok: true, data: { N: G.N, E: G.E, referencia: !!idxOSM } });
    } else if (tipo === "ruta") {
      self.postMessage({ id, ok: true, data: calcular(ev.data.stops, ev.data.q, ev.data.qOpciones) });
    } else if (tipo === "criticos") {
      self.postMessage({ id, ok: true, data: criticos(ev.data.q) });
    } else if (tipo === "referencia") {
      if (!idxOSM) throw new Error("Sin tabla de nodos OSM");
      self.postMessage({ id, ok: true, data: medirNodosOSM(ev.data.tramos, ev.data.q) });
    } else if (tipo === "ajustar") {
      const n = cercano(ev.data.pos[0], ev.data.pos[1]);
      if (n < 0) throw new Error(FUERA);
      self.postMessage({ id, ok: true, data: [G!.lon[n], G!.lat[n]] });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
