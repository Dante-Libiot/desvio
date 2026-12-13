"use client";

import { useEffect, useRef, useState } from "react";
import { duracion, entero, extra, km, pct, reduccion } from "../lib/format";
import type { Referencia } from "../lib/router";
import { buscar, type Sugerencia } from "../lib/geocodificar";
import type { Lugar, LonLat, RouteResult, Stop } from "../lib/types";

/* ---------- Marca ---------- */
export function Marca() {
  return (
    <div className="marca">
      <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="6" fill="#0f6e46" />
        <rect x="2.5" y="2.5" width="27" height="27" rx="4" fill="none" stroke="#fff" strokeWidth="2" />
        <path d="M11 25V15.5c0-2 1.2-3.3 3.2-3.3H21" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
        <path d="M18.5 8l4.5 4.2-4.5 4.2" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h1>Desvío</h1>
    </div>
  );
}

/* ---------- Buscador de direcciones (Photon, OpenStreetMap) ---------- */

export function Buscador({ bbox, onElegir }: { bbox: [number, number, number, number] | null; onElegir: (pos: LonLat, nombre: string) => void }) {
  const [texto, setTexto] = useState("");
  const [res, setRes] = useState<Sugerencia[]>([]);
  const [error, setError] = useState(false);
  const t = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pedido = useRef(0);
  const [vacio, setVacio] = useState(false);

  useEffect(() => {
    clearTimeout(t.current);
    if (texto.trim().length < 3) { pedido.current++; setRes([]); setVacio(false); setError(false); return; }
    const mio = ++pedido.current;
    t.current = setTimeout(async () => {
      try {
        const l = await buscar(texto.trim(), bbox);
        if (mio !== pedido.current) return;
        setError(false); setRes(l); setVacio(l.length === 0);
      } catch { if (mio === pedido.current) { setError(true); setRes([]); } }
    }, 450);
  }, [texto, bbox]);

  return (
    <div className="buscador">
      <label htmlFor="buscar" className="ayuda" style={{ display: "block" }}>Busca una dirección o haz clic en el mapa para agregar una parada.</label>
      <input id="buscar" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Ej.: Plaza Yungay" autoComplete="off" />
      {error && <p className="mal" style={{ marginTop: 6 }}>No se pudo buscar la dirección. Marca la parada en el mapa.</p>}
      {vacio && !error && <p className="ayuda" style={{ marginTop: 6 }}>No encontramos esa dirección en el Gran Santiago. Prueba con calle y comuna, o márcala en el mapa.</p>}
      {res.length > 0 && (
        <ul className="sugerencias">
          {res.map((s, i) => (
            <li key={i}>
              <button onClick={() => { onElegir(s.pos, s.nombre); pedido.current++; setTexto(""); setRes([]); setVacio(false); }}>
                {s.nombre}<small>{s.detalle}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Paradas ---------- */
export function Paradas({ stops, nombres, onQuitar, onGuardar, puedeGuardar }: {
  stops: Stop[]; nombres: Record<string, string>; onQuitar: (id: string) => void;
  onGuardar: (s: Stop, nombre: string, tipo: Lugar["tipo"]) => Promise<void>; puedeGuardar: boolean;
}) {
  const [guardando, setGuardando] = useState<string | null>(null);
  const [nombre, setNombre] = useState("");
  const [tipo, setTipo] = useState<Lugar["tipo"]>("casa");

  if (stops.length === 0)
    return <div className="vacio">Marca al menos dos paradas: la entrega donde estás y la siguiente. Puedes agregar más para planificar la jornada completa.</div>;

  return (
    <ul className="paradas">
      {stops.map((s) => (
        <li key={s.id}>
          <div className="parada">
            <span className="letra" aria-hidden="true">{s.label}</span>
            <span className="nombre" title={nombres[s.id]}>{nombres[s.id] ?? "Punto en el mapa"}</span>
            <span className="acciones">
              {puedeGuardar && (
                <button className="boton fantasma" onClick={() => { setGuardando(guardando === s.id ? null : s.id); setNombre(nombres[s.id] ?? ""); }}
                  aria-label={`Guardar parada ${s.label} en mis lugares`} title="Guardar en mis lugares">
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2h8v12l-4-3-4 3z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
                </button>
              )}
              <button className="boton fantasma" onClick={() => onQuitar(s.id)} aria-label={`Quitar parada ${s.label}`} title="Quitar">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              </button>
            </span>
          </div>
          {guardando === s.id && (
            <form className="guardar-inline" onSubmit={async (e) => { e.preventDefault(); await onGuardar(s, nombre || "Mi lugar", tipo); setGuardando(null); }}>
              <input value={nombre} onChange={(e) => setNombre(e.target.value)} aria-label="Nombre del lugar" placeholder="Nombre" />
              <select value={tipo} onChange={(e) => setTipo(e.target.value as Lugar["tipo"])} aria-label="Tipo de lugar">
                <option value="casa">Casa</option><option value="bodega">Bodega</option><option value="trabajo">Trabajo</option><option value="otro">Otro</option>
              </select>
              <button className="boton primario" type="submit">Guardar</button>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ---------- Nivel de protección (q lo elige el usuario) ---------- */
export function Proteccion({ opciones, q, onQ, res }: { opciones: number[]; q: number; onQ: (q: number) => void; res: RouteResult | null }) {
  const porQ = new Map(res?.porQ.map((x) => [x.q, x]) ?? []);
  return (
    <>
      <div className="niveles" role="group" aria-label="Nivel de protección">
        {opciones.map((x) => {
          const r = porQ.get(x);
          const sub = r && res
            ? (r.sinAlternativa > 0 ? "parcial" : extra(r.metrics.tiempo - res.rapida.tiempo))
            : x === 0.01 ? "sugerido" : " ";
          return (
            <button key={x} className="nivel" aria-pressed={x === q} onClick={() => onQ(x)}>
              <strong>{pct(x)}</strong>
              <span>{sub}</span>
            </button>
          );
        })}
      </div>
      <p className="explica-q">
        Evita el {pct(q)} de las cuadras del Gran Santiago con más siniestros o más delitos. Más protección significa desvíos más largos: elige lo que te convenga según cuánto tiempo pasas manejando y cuánto entregando.
      </p>
    </>
  );
}

/* ---------- Resultado ---------- */
function FlechaDesvio() {
  return (
    <svg width="54" height="54" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M17 46V27c0-4 2.5-6.5 6.5-6.5H38" fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M33 12l8.5 8.5L33 29" fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Visto() {
  return (
    <svg width="50" height="50" viewBox="0 0 50 50" aria-hidden="true">
      <path d="M12 26l9 9 17-19" fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Senal({ res }: { res: RouteResult }) {
  const dt = res.segura.tiempo - res.rapida.tiempo;
  const evitados = res.rapida.criticos - res.segura.criticos;
  if (res.rapida.criticos === 0 || evitados <= 0 && Math.round(dt) <= 0) {
    return (
      <div className="señal" role="status">
        <div className="señal-borde">
          <span className="cifra">Sin desvío</span>
          <span className="texto">Tu ruta más rápida ya evita las cuadras críticas.</span>
          <Visto />
        </div>
      </div>
    );
  }
  const sinRuta = res.sinAlternativa > 0 && evitados <= 0;
  // El desvío evita las cuadras críticas, pero si es muy largo puede sumar más riesgo total.
  const sube = (a: number, b: number) => (a > 0 && b > a * 1.05 ? Math.round((b / a - 1) * 100) : 0);
  const subeSin = sube(res.rapida.siniestros, res.segura.siniestros), subeRob = sube(res.rapida.delitos, res.segura.delitos);
  const cuales = [subeSin && `más siniestros (+${subeSin} %)`, subeRob && `más exposición a robos (+${subeRob} %)`].filter(Boolean).join(" y ");
  const peor = !sinRuta && cuales !== "";
  const aviso = sinRuta || peor;
  return (
    <div className={"señal" + (aviso ? " aviso" : "")} role="status">
      <div className="señal-borde">
        <span className="cifra">{extra(dt)}</span>
        <span className="texto">
          {sinRuta
            ? "No hay ruta sin tramos críticos con este nivel: se usa la que pasa por menos."
            : peor
              ? `Evita ${evitados} ${evitados === 1 ? "tramo crítico" : "tramos críticos"}, pero el desvío suma ${cuales}. Prueba otra protección.`
              : `para evitar ${evitados} ${evitados === 1 ? "tramo crítico" : "tramos críticos"}`}
        </span>
        <FlechaDesvio />
      </div>
    </div>
  );
}

export function Comparacion({ res, ref_, refEstado }: { res: RouteResult; ref_: Referencia | null; refEstado: "" | "cargando" | "error" }) {
  const r = res.rapida, s = res.segura, n = ref_?.m;
  const filas: [string, string | null, string, string, string][] = [
    ["Tiempo", n ? duracion(n.tiempo) : null, duracion(r.tiempo), duracion(s.tiempo), reduccion(r.tiempo, s.tiempo)],
    ["Distancia", n ? km(n.largo) : null, km(r.largo), km(s.largo), reduccion(r.largo, s.largo)],
    ["Tramos críticos", n ? entero(n.criticos) : null, entero(r.criticos), entero(s.criticos), reduccion(r.criticos, s.criticos)],
    ["Siniestros", n ? entero(n.siniestros) : null, entero(r.siniestros), entero(s.siniestros), reduccion(r.siniestros, s.siniestros)],
    ["Exp. a robos", n ? entero(n.delitos) : null, entero(r.delitos), entero(s.delitos), reduccion(r.delitos, s.delitos)],
  ];
  return (
    <>
      <table className={"tabla" + (n ? " con-ref" : "")}>
        <thead><tr><th scope="col"><span className="sr">Indicador</span></th>{n && <th scope="col" className="ref">Navegador</th>}<th scope="col">Rápida</th><th scope="col">Desvío</th><th scope="col">Cambio</th></tr></thead>
        <tbody>
          {filas.map(([nom, nv, a, b, d]) => (
            <tr key={nom}><td>{nom}</td>{n && <td className="ref">{nv}</td>}<td>{a}</td><td className="seg">{b}</td><td className="delta">{d}</td></tr>
          ))}
        </tbody>
      </table>
      {ref_ && (
        <p className="ayuda" style={{ marginTop: 8 }}>
          Navegador: la ruta que sugiere un navegador convencional (OSRM, sobre OpenStreetMap), medida con el mismo modelo de tiempo y riesgo. El propio navegador estima {duracion(ref_.segOSRM)}.
        </p>
      )}
      {refEstado === "error" && <p className="ayuda" style={{ marginTop: 8 }}>No se pudo obtener la ruta del navegador de referencia.</p>}
      <div className="leyenda-rutas">
        <span><i style={{ background: "repeating-linear-gradient(90deg,#5b6166 0 7px,transparent 7px 12px)" }} />Ruta rápida</span>
        <span><i style={{ background: "#0f6e46" }} />Ruta con desvío</span>
        {ref_ && <span><i style={{ background: "#7a3fc2" }} />Navegador</span>}
      </div>
      <p className="ayuda" style={{ marginTop: 10 }}>
        Tramo crítico: cuadra dentro del {pct(res.q)} del Gran Santiago con más siniestros o más robos. Las cuadras críticas a menos de 150 m de una parada se aceptan, porque la dirección de entrega no se puede cambiar. Exposición a robos: robos registrados por Carabineros en las cuadras que recorres, ponderados por la distancia.
      </p>
      {res.sinAlternativa > 0 && (
        <p className="ayuda" style={{ marginTop: 10 }}>
          Con este nivel, en {res.sinAlternativa} {res.sinAlternativa === 1 ? "tramo" : "tramos"} entre paradas no hay forma de llegar sin pasar por cuadras críticas; ahí se usa la ruta que pasa por menos. Los niveles marcados como "parcial" no protegen todos los tramos.
        </p>
      )}
    </>
  );
}
