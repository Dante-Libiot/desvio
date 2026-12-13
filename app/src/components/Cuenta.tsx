"use client";

import type { Session } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { duracion, pct } from "../lib/format";
import type { Lugar } from "../lib/types";

export interface Recorrido {
  id: string;
  creado: string;
  q: number;
  paradas: [number, number][];
  min_rapida: number;
  min_segura: number;
  criticos_rapida: number;
  criticos_segura: number;
}

const TIPOS: Record<Lugar["tipo"], string> = { casa: "Casa", bodega: "Bodega", trabajo: "Trabajo", otro: "Otro" };

export default function Cuenta({ sesion, lugares, recorridos, qPreferido, opciones, onCerrar, onQPreferido, onBorrarLugar, onCargar }: {
  sesion: Session | null; lugares: Lugar[]; recorridos: Recorrido[]; qPreferido: number; opciones: number[];
  onCerrar: () => void; onQPreferido: (q: number) => void; onBorrarLugar: (id: string) => void; onCargar: (r: Recorrido) => void;
}) {
  const [email, setEmail] = useState("");
  const [estado, setEstado] = useState<"" | "enviando" | "enviado" | "error">("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onCerrar();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onCerrar]);

  async function entrar(e: React.FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setEstado("enviando");
    const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } });
    if (error) { setEstado("error"); setMsg(error.message); } else setEstado("enviado");
  }

  return (
    <div className="velo" onClick={onCerrar}>
      <aside className="hoja" role="dialog" aria-modal="true" aria-label="Tu cuenta" onClick={(e) => e.stopPropagation()}>
        <div className="cabecera">
          <strong style={{ fontSize: 20, fontWeight: 800 }}>Tu cuenta</strong>
          <button className="boton fantasma" onClick={onCerrar} aria-label="Cerrar">Cerrar</button>
        </div>

        {!supabase && (
          <section className="seccion">
            <p className="ayuda">Las cuentas aún no están activadas en esta publicación. Puedes usar Desvío como invitado: las rutas funcionan igual, pero no se guardan tus lugares ni tus recorridos.</p>
          </section>
        )}

        {supabase && !sesion && (
          <section className="seccion">
            <h2>Entra con tu correo</h2>
            <p className="ayuda">Te enviamos un enlace para entrar, sin contraseña. Con una cuenta guardas tu casa, tus bodegas y tus recorridos, y tu nivel de protección queda listo cada vez que abras Desvío.</p>
            <form onSubmit={entrar}>
              <label className="campo">Correo
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tu@correo.cl" autoComplete="email" />
              </label>
              <button className="boton primario" disabled={estado === "enviando"}>{estado === "enviando" ? "Enviando enlace…" : "Enviar enlace"}</button>
            </form>
            {estado === "enviado" && <p className="ok">Listo. Revisa tu correo y abre el enlace en este mismo navegador.</p>}
            {estado === "error" && <p className="mal">No se pudo enviar el enlace: {msg}</p>}
          </section>
        )}

        {supabase && sesion && (
          <>
            <section className="seccion">
              <h2>{sesion.user.email}</h2>
              <label className="campo">Protección preferida
                <select value={qPreferido} onChange={(e) => onQPreferido(Number(e.target.value))}>
                  {opciones.map((x) => <option key={x} value={x}>{pct(x)} de las cuadras más riesgosas</option>)}
                </select>
              </label>
              <button className="boton" onClick={() => supabase!.auth.signOut()}>Cerrar sesión</button>
            </section>

            <section className="seccion">
              <h2>Mis lugares <small>{lugares.length}</small></h2>
              {lugares.length === 0 ? (
                <p className="ayuda">Aún no guardas lugares. Marca una parada en el mapa y usa el ícono de guardar junto a ella.</p>
              ) : (
                <ul className="lista">
                  {lugares.map((l) => (
                    <li key={l.id}>
                      <span>{l.nombre}<small>{TIPOS[l.tipo]}</small></span>
                      <button className="boton fantasma" onClick={() => onBorrarLugar(l.id)}>Borrar</button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="seccion">
              <h2>Recorridos guardados <small>{recorridos.length}</small></h2>
              {recorridos.length === 0 ? (
                <p className="ayuda">Cuando calcules una ruta, usa "Guardar recorrido" para volver a ella después.</p>
              ) : (
                <ul className="lista">
                  {recorridos.map((r) => (
                    <li key={r.id}>
                      <span>
                        {r.paradas.length} paradas, protección {pct(r.q)}
                        <small>{new Date(r.creado).toLocaleDateString("es-CL", { day: "numeric", month: "short" })}: desvío de {duracion((r.min_segura - r.min_rapida) * 60)}, tramos críticos {r.criticos_rapida} → {r.criticos_segura}</small>
                      </span>
                      <button className="boton" onClick={() => onCargar(r)}>Abrir</button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
