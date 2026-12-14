"use client";

import type { Session } from "@supabase/supabase-js";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pct } from "../lib/format";
import { enlaceDesvio, enlaceParadas, escribirCaso, leerCaso } from "../lib/enlaces";
import { nombreDe } from "../lib/geocodificar";
import { cargarHexagonos, Router, rutaNavegador, type Referencia, type RutaOSRM } from "../lib/router";
import { supabase } from "../lib/supabase";
import type { Lugar, LonLat, Meta, RouteResult, Stop } from "../lib/types";
import Cuenta, { type Recorrido } from "./Cuenta";
import { Buscador, Comparacion, Marca, Paradas, Proteccion, Senal } from "./Panel";

const MapView = dynamic(() => import("./MapView"), { ssr: false });

const LETRAS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const MAX_PARADAS = 26;
const Q_DEF = [0.005, 0.01, 0.02, 0.05, 0.1];

const mes = (f: string) => new Date(f.slice(0, 10) + "T12:00:00").toLocaleDateString("es-CL", { month: "long", year: "numeric" });

export default function DesvioApp() {
  const router = useRef<Router | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [estado, setEstado] = useState<"cargando" | "listo" | "error">("cargando");
  const [error, setError] = useState("");
  const [stops, setStops] = useState<Stop[]>([]);
  const stopsRef = useRef<Stop[]>([]);
  stopsRef.current = stops;
  const [nombres, setNombres] = useState<Record<string, string>>({});
  const [q, setQ] = useState(0.01);
  const [res, setRes] = useState<RouteResult | null>(null);
  const [calculando, setCalculando] = useState(false);
  const [criticos, setCriticos] = useState<GeoJSON.FeatureCollection | null>(null);
  const [hex, setHex] = useState<GeoJSON.FeatureCollection | null>(null);
  const [verCriticos, setVerCriticos] = useState(true);
  const [verDelitos, setVerDelitos] = useState(false);
  const [verReferencia, setVerReferencia] = useState(true);
  const [osrm, setOsrm] = useState<RutaOSRM | null>(null);
  const [ref, setRef] = useState<Referencia | null>(null);
  const [refEstado, setRefEstado] = useState<"" | "cargando" | "error">("");
  const [hayReferencia, setHayReferencia] = useState(false);
  const [sesion, setSesion] = useState<Session | null>(null);
  const [cuentaAbierta, setCuentaAbierta] = useState(false);
  const [lugares, setLugares] = useState<Lugar[]>([]);
  const [recorridos, setRecorridos] = useState<Recorrido[]>([]);
  const [qPref, setQPref] = useState(0.01);
  const [aviso, setAviso] = useState("");
  const seq = useRef(0);
  const opciones = meta?.q_opciones ?? Q_DEF;

  // Carga de la red y los datos
  useEffect(() => {
    const r = new Router();
    router.current = r;
    (async () => {
      try {
        const m: Meta = await (await fetch("/data/meta.json")).json();
        setMeta(m);
        const info = await r.init("/data/grafo.bin", m.radio_acceso, "/data/nodos.bin");
        setHayReferencia(info.referencia);
        setEstado("listo");
      } catch (e) {
        setEstado("error");
        setError(e instanceof Error ? e.message : "No se pudo cargar la red vial.");
      }
    })();
    cargarHexagonos("/data/hex.bin").then(setHex).catch(() => setHex(null));
    return () => r.terminar();
  }, []);

  // Caso compartido en la dirección (#p=...&q=...): se lee una vez, cuando la red está lista
  const casoLeido = useRef(false);
  useEffect(() => {
    if (estado !== "listo" || casoLeido.current) return;
    const caso = leerCaso(location.hash);
    if (caso.q !== null) {
      const o = (meta?.q_opciones ?? Q_DEF).find((x) => Math.abs(x - caso.q!) < 1e-9);
      if (o) setQ(o);
    }
    if (caso.paradas.length === 0) { casoLeido.current = true; return; }
    (async () => {
      const nuevos: Stop[] = [];
      for (const pos of caso.paradas) {
        try { nuevos.push({ id: Math.random().toString(36).slice(2), label: LETRAS[nuevos.length], pos: await router.current!.ajustar(pos) }); } catch { /* fuera del área */ }
      }
      setStops(nuevos);
      setNombres(Object.fromEntries(nuevos.map((s) => [s.id, "Parada del enlace"])));
      casoLeido.current = true;
      nuevos.forEach(async (s) => { const nm = await nombreDe(s.pos); if (nm) setNombres((n) => ({ ...n, [s.id]: nm })); });
    })();
  }, [estado, meta]);

  useEffect(() => {
    if (casoLeido.current) escribirCaso(stops.map((s) => s.pos), q);
  }, [stops, q]);

  // Tramos críticos del q elegido
  useEffect(() => {
    if (estado !== "listo") return;
    router.current!.criticos(q).then(setCriticos);
  }, [estado, q]);

  // Ruta
  useEffect(() => {
    if (estado !== "listo") return;
    if (stops.length < 2) { setRes(null); return; }
    const mio = ++seq.current;
    setCalculando(true);
    router.current!.ruta(stops.map((s) => s.pos), q, opciones).then((r) => {
      if (mio !== seq.current) return;
      setRes(r); setCalculando(false);
      if (r.sinRuta > 0) setAviso(`${r.sinRuta === 1 ? "Un tramo" : `${r.sinRuta} tramos`} entre paradas no tiene camino por calles y no se cuenta. Mueve esa parada a una calle cercana.`);
    }).catch((e) => { if (mio !== seq.current) return; setCalculando(false); setRes(null); setAviso(e.message); });
  }, [estado, stops, q, opciones]);

  // Ruta de un navegador convencional (OSRM): se pide una vez por cada cambio de paradas
  useEffect(() => {
    if (estado !== "listo" || !hayReferencia || stops.length < 2) { setOsrm(null); setRefEstado(""); return; }
    let vigente = true;
    setOsrm(null); setRefEstado("cargando");
    const t = setTimeout(() => {
      rutaNavegador(stops.map((s) => s.pos))
        .then((r) => { if (vigente) setOsrm(r); })
        .catch(() => { if (vigente) setRefEstado("error"); });
    }, 500);
    return () => { vigente = false; clearTimeout(t); };
  }, [estado, hayReferencia, stops]);

  // ...y se mide con el mismo modelo y el nivel de protección elegido
  useEffect(() => {
    if (!osrm) { setRef(null); return; }
    let vigente = true;
    router.current!.referencia(osrm.tramos, q)
      .then(({ m }) => { if (vigente) { setRef({ ...osrm, m }); setRefEstado(""); } })
      .catch(() => { if (vigente) { setRef(null); setRefEstado("error"); } });
    return () => { vigente = false; };
  }, [osrm, q]);

  // Sesión de Supabase
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSesion(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSesion(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const cargarCuenta = useCallback(async () => {
    if (!supabase || !sesion) { setLugares([]); setRecorridos([]); return; }
    const [l, r, p] = await Promise.all([
      supabase.from("lugares").select("id,nombre,tipo,lon,lat").order("creado", { ascending: true }),
      supabase.from("recorridos").select("*").order("creado", { ascending: false }).limit(20),
      supabase.from("perfiles").select("q_preferido").eq("id", sesion.user.id).maybeSingle(),
    ]);
    if (l.data) setLugares(l.data as Lugar[]);
    if (r.data) setRecorridos(r.data as Recorrido[]);
    if (p.data?.q_preferido) { setQPref(p.data.q_preferido); setQ(p.data.q_preferido); }
  }, [sesion]);

  useEffect(() => { cargarCuenta(); }, [cargarCuenta]);

  const reetiquetar = (l: Stop[]) => l.map((s, i) => ({ ...s, label: LETRAS[i] }));

  const agregar = useCallback(async (pos: LonLat, nombre?: string) => {
    if (estado !== "listo") return;
    if (stopsRef.current.length >= MAX_PARADAS) { setAviso(`Puedes marcar hasta ${MAX_PARADAS} paradas.`); return; }
    const id = Math.random().toString(36).slice(2);
    let enRed: LonLat;
    try { enRed = await router.current!.ajustar(pos); }
    catch (e) { setAviso(e instanceof Error ? e.message : "No se pudo agregar la parada."); return; }
    setStops((l) => (l.length >= MAX_PARADAS ? l : reetiquetar([...l, { id, label: "", pos: enRed }])));
    setNombres((n) => ({ ...n, [id]: nombre ?? "Buscando dirección…" }));
    if (!nombre) {
      const nm = await nombreDe(pos);
      setNombres((n) => ({ ...n, [id]: nm ?? "Punto en el mapa" }));
    }
  }, [estado]);

  const mover = useCallback(async (id: string, pos: LonLat) => {
    let enRed: LonLat;
    try { enRed = await router.current!.ajustar(pos); }
    catch (e) { setAviso(e instanceof Error ? e.message : "No se pudo mover la parada."); setStops((l) => [...l]); return; }
    setStops((l) => l.map((s) => (s.id === id ? { ...s, pos: enRed } : s)));
    const nm = await nombreDe(pos);
    setNombres((n) => ({ ...n, [id]: nm ?? "Punto en el mapa" }));
  }, []);

  const quitar = (id: string) => setStops((l) => reetiquetar(l.filter((s) => s.id !== id)));

  const casa = useMemo(() => {
    const c = lugares.find((l) => l.tipo === "casa");
    return c ? ([c.lon, c.lat] as LonLat) : null;
  }, [lugares]);

  async function guardarLugar(s: Stop, nombre: string, tipo: Lugar["tipo"]) {
    if (!supabase || !sesion) return;
    const { error } = await supabase.from("lugares").insert({ user_id: sesion.user.id, nombre, tipo, lon: s.pos[0], lat: s.pos[1] });
    setAviso(error ? `No se pudo guardar el lugar: ${error.message}` : `Guardado en tus lugares: ${nombre}`);
    cargarCuenta();
  }

  async function guardarRecorrido() {
    if (!supabase || !sesion || !res) return;
    const { error } = await supabase.from("recorridos").insert({
      user_id: sesion.user.id, q, paradas: stops.map((s) => s.pos),
      min_rapida: res.rapida.tiempo / 60, min_segura: res.segura.tiempo / 60,
      criticos_rapida: res.rapida.criticos, criticos_segura: res.segura.criticos,
    });
    setAviso(error ? `No se pudo guardar el recorrido: ${error.message}` : "Recorrido guardado");
    cargarCuenta();
  }

  async function cambiarQPref(x: number) {
    setQPref(x); setQ(x);
    if (supabase && sesion) await supabase.from("perfiles").upsert({ id: sesion.user.id, q_preferido: x });
  }

  async function borrarLugar(id: string) {
    if (!supabase) return;
    await supabase.from("lugares").delete().eq("id", id);
    cargarCuenta();
  }

  function cargarRecorrido(r: Recorrido) {
    const nuevos = r.paradas.map((p, i) => ({ id: Math.random().toString(36).slice(2), label: LETRAS[i], pos: p as LonLat }));
    setStops(nuevos);
    setNombres(Object.fromEntries(nuevos.map((s) => [s.id, "Parada guardada"])));
    setQ(r.q);
    setCuentaAbierta(false);
    nuevos.forEach(async (s) => { const nm = await nombreDe(s.pos); if (nm) setNombres((n) => ({ ...n, [s.id]: nm })); });
  }

  function miUbicacion() {
    if (!navigator.geolocation) { setAviso("Tu navegador no permite obtener la ubicación."); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => agregar([p.coords.longitude, p.coords.latitude], "Mi ubicación"),
      () => setAviso("No se pudo obtener tu ubicación. Revisa el permiso del navegador."),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  const gmaps = useMemo(() => (res ? enlaceDesvio(res.geomSegura) : null), [res]);
  const gcmp = useMemo(() => (res ? enlaceParadas(res.stops) : null), [res]);

  async function copiarEnlace() {
    try { await navigator.clipboard.writeText(location.href); setAviso("Enlace copiado: reproduce estas paradas y esta protección."); }
    catch { setAviso("No se pudo copiar. Copia la dirección del navegador: ya incluye tus paradas."); }
  }

  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(""), 4000);
    return () => clearTimeout(t);
  }, [aviso]);

  return (
    <main className="app">
      <section className="panel" aria-label="Planificar ruta">
        <header className="cabecera">
          <Marca />
          <button className="boton" onClick={() => setCuentaAbierta(true)}>
            {sesion ? "Mi cuenta" : "Entrar"}
          </button>
        </header>
        <p className="bajada">La ruta más rápida entre tus entregas, sin las cuadras más peligrosas de Santiago.</p>

        <section className="seccion" aria-labelledby="t-paradas">
          <h2 id="t-paradas">Paradas <small>{stops.length > 0 ? `${stops.length} de ${MAX_PARADAS}` : ""}</small></h2>
          <Buscador bbox={meta?.bbox ?? null} onElegir={(pos, n) => agregar(pos, n)} />
          <div className="atajos">
            <button className="chip" onClick={miUbicacion}>Mi ubicación</button>
            {lugares.map((l) => (
              <button key={l.id} className="chip" onClick={() => agregar([l.lon, l.lat], l.nombre)}>{l.nombre}</button>
            ))}
            {stops.length > 0 && <button className="chip" onClick={() => { setStops([]); setNombres({}); }}>Limpiar</button>}
          </div>
          <Paradas stops={stops} nombres={nombres} onQuitar={quitar} onGuardar={guardarLugar} puedeGuardar={!!sesion} />
        </section>

        <section className="seccion" aria-labelledby="t-proteccion">
          <h2 id="t-proteccion">Protección</h2>
          <Proteccion opciones={opciones} q={q} onQ={setQ} res={res} />
        </section>

        {res && (
          <section className="seccion" aria-labelledby="t-resultado" aria-busy={calculando}>
            <h2 id="t-resultado">Tu ruta <small>{calculando ? "Recalculando…" : `protección ${pct(q)}`}</small></h2>
            <Senal res={res} />
            <Comparacion res={res} ref_={verReferencia ? ref : null} refEstado={refEstado} />
            <div className="acciones-ruta">
              {gmaps && <a className="boton primario" href={gmaps.url} target="_blank" rel="noopener noreferrer">Navegar el desvío en Google Maps</a>}
              <button className="boton" onClick={copiarEnlace}>Copiar enlace</button>
              {sesion && <button className="boton" onClick={guardarRecorrido}>Guardar recorrido</button>}
            </div>
            {gmaps && (
              <p className="ayuda" style={{ marginTop: 8 }}>
                {gmaps.truncado ? `Google Maps admite pocos puntos por enlace: se abren las primeras ${gmaps.paradasIncluidas} paradas. ` : ""}
                Los puntos intermedios del desvío aparecen en Google Maps como paradas.{" "}
                {gcmp && <a href={gcmp.url} target="_blank" rel="noopener noreferrer">Ver la ruta que calcula Google con tus paradas</a>}
              </p>
            )}
          </section>
        )}

        <section className="seccion capas" aria-labelledby="t-capas">
          <h2 id="t-capas">En el mapa</h2>
          <label><input type="checkbox" checked={verCriticos} onChange={(e) => setVerCriticos(e.target.checked)} />
            Cuadras críticas <span className="muestra" style={{ background: "#e3a008" }} /> siniestros <span className="muestra" style={{ background: "#b3261e" }} /> delitos</label>
          <label><input type="checkbox" checked={verReferencia} onChange={(e) => setVerReferencia(e.target.checked)} disabled={!hayReferencia} />
            Ruta de un navegador convencional <span className="muestra" style={{ background: "#7a3fc2" }} /></label>
          <label><input type="checkbox" checked={verDelitos} onChange={(e) => setVerDelitos(e.target.checked)} disabled={!hex} />
            Robos registrados por Carabineros (últimos 12 meses)</label>
        </section>

        <footer className="pie">
          <p>Siniestros de tránsito: CONASET {meta?.conaset.periodo ?? "2020–2025"}, entre las {meta?.conaset.jornada[0] ?? 8} y las {meta?.conaset.jornada[1] ?? 21} h. Robos con violencia y con fuerza: STOP Carabineros, {meta ? `${mes(meta.stop.desde)} a ${mes(meta.stop.hasta)}` : "últimos 12 meses"}. Red vial: OpenStreetMap.</p>
          <p>Tiempos sin congestión: 80 % de la velocidad máxima de cada calle y 22,5 s por semáforo. En hora punta pueden ser cerca de un 50 % mayores. Proyecto de Grafos y Algoritmos, Universidad Diego Portales.</p>
        </footer>
      </section>

      <section className="mapa" aria-label="Mapa">
        <MapView bbox={meta?.bbox ?? null} stops={stops} casa={casa} geomRapida={res?.geomRapida ?? []} geomSegura={res?.geomSegura ?? []} geomReferencia={verReferencia && ref ? [ref.geom] : []}
          criticos={criticos} hexagonos={hex} verCriticos={verCriticos} verDelitos={verDelitos} onClick={agregar} onMover={mover} />
        {estado === "cargando" && (
          <div className="aviso-mapa cargando" role="status"><span>Cargando la red vial del Gran Santiago</span><span className="barra" /></div>
        )}
        {estado === "error" && <div className="aviso-mapa error" role="alert">{error} Recarga la página para intentarlo de nuevo.</div>}
        {estado === "listo" && stops.length < 2 && !aviso && (
          <div className="aviso-mapa">{stops.length === 0 ? "Haz clic en el mapa para marcar tu primera parada." : "Marca la siguiente parada."}</div>
        )}
        {aviso && <div className="aviso-mapa" role="status">{aviso}</div>}
        {meta?.demo && (
          <div className="aviso-mapa error" style={{ top: "auto", bottom: 16 }} role="note">
            Datos de prueba (grilla sintética). Corre el pipeline y copia la carpeta web/ a public/data/ antes de publicar.
          </div>
        )}
      </section>

      {cuentaAbierta && (
        <Cuenta sesion={sesion} lugares={lugares} recorridos={recorridos} qPreferido={qPref} opciones={opciones}
          onCerrar={() => setCuentaAbierta(false)} onQPreferido={cambiarQPref} onBorrarLugar={borrarLugar} onCargar={cargarRecorrido} />
      )}
    </main>
  );
}
