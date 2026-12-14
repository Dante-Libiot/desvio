# Desvío

**La ruta más rápida entre tus entregas, sin las cuadras más peligrosas del Gran Santiago.**

App web para repartidores de última milla. Entrega la ruta de mínimo tiempo entre una lista de paradas, evitando las cuadras con más siniestros de tránsito o más robos. Tú eliges qué tan estricta es la protección y la app te muestra cuánto tiempo extra cuesta.

En línea: https://desvio-steel.vercel.app

Proyecto semestral de Grafos y Algoritmos, Universidad Diego Portales, 2026.
Autores: Dante Libiot, Matías Vásquez, Luciano Bosio y Agustín Zúñiga.

## Qué hace la app

1. **Marcas tus paradas.** Buscas una dirección o haces clic en el mapa (hasta 26 paradas, en el orden en que las visitarás). También puedes usar "Mi ubicación" o un lugar guardado, como tu casa.
2. **Eliges la protección.** Hay cinco niveles: 0,5 %, 1 %, 2 %, 5 % y 10 %. Un nivel de 1 % significa evitar el 1 % de las cuadras del Gran Santiago con más siniestros o más robos. Más protección da desvíos más largos.
3. **Ves el resultado.** Un letrero indica el tiempo extra del desvío y cuántas cuadras críticas evita. Debajo, una tabla compara las rutas en tiempo, distancia, cuadras críticas, siniestros y exposición a robos.

En el mapa aparecen tres rutas:

| Color | Ruta |
|---|---|
| Gris | La más rápida, sin ninguna restricción |
| Verde | El desvío: la más rápida que respeta la protección elegida |
| Morado | La que sugiere un navegador convencional (OSRM, sobre OpenStreetMap), medida con el mismo modelo de tiempo y riesgo de Desvío. Sirve de punto de comparación |

Las cuadras críticas se dibujan en amarillo (por siniestros) y en rojo (por robos). Opcionalmente se puede mostrar el mapa de calor de robos registrados por Carabineros.

### Otras funciones

- **Navegar con Google Maps.** El botón abre el desvío en Google Maps con tus paradas más algunos puntos de la ruta, para que Google no vuelva al camino rápido. Google admite 9 puntos intermedios en computador y 3 en celular; si tienes más paradas, se abren las primeras. Junto al botón hay un enlace para ver la ruta que calcula Google con solo tus paradas.
- **Enlace para compartir.** "Copiar enlace" guarda las paradas y el nivel de protección en la dirección, así que quien lo abra ve exactamente el mismo caso.
- **Cuenta.** Con tu correo (sin contraseña, por un enlace de acceso) guardas lugares como tu casa, recorridos y tu nivel de protección preferido. Sin cuenta, la app funciona igual como invitado.
- **Avisos.** Si no existe una ruta que evite todas las cuadras críticas, el nivel aparece como "parcial": se entrega la que menos pasa por ellas. Si el desvío suma más siniestros o más robos que la ruta rápida, el letrero amarillo lo dice y señala cuál sube. Si una parada queda a más de 1,5 km de las calles del Gran Santiago, la app la rechaza con un mensaje.

## Cómo calcula la ruta

**La red.** Las calles del Gran Santiago vienen de OpenStreetMap: 121.127 intersecciones y 297.900 tramos dirigidos. La app guarda la red completa en el navegador y calcula la ruta ahí mismo, con el algoritmo de Dijkstra y un montículo binario, en un Web Worker. Cada cálculo del desvío toma milisegundos y ocurre en tu navegador. Solo salen a servicios externos el buscador de direcciones (el texto que escribes y los nombres de las calles de tus paradas), la ruta morada de OSRM (las coordenadas de tus paradas) y, si tienes cuenta, lo que guardas en Supabase.

**El riesgo de cada cuadra.**
- *Siniestros:* accidentes de tránsito de CONASET 2020–2025, entre las 8:00 y las 21:00, asignados a la cuadra más cercana (a menos de 25 m).
- *Robos:* robos con violencia y con fuerza de STOP Carabineros, de los últimos 12 meses, en hexágonos de 150 m. Cada cuadra toma el promedio de los hexágonos que atraviesa.
- Cada cuadra recibe un percentil de siniestros y otro de robos, comparado con todas las del Gran Santiago. Una cuadra es **crítica** si cualquiera de los dos queda dentro del top `q`.

**La restricción.** Los arcos críticos se eliminan de la red. Una excepción: las cuadras críticas que están a menos de 150 m de una parada se aceptan, porque la dirección de entrega no se puede cambiar. Si aun así no existe camino, se usa un respaldo que no prohíbe las cuadras críticas, pero cobra 120 s por cada una. Así se evitan solo cuando el rodeo cuesta menos de dos minutos.

**El tiempo.** Cada tramo demora su largo dividido por el 80 % de la velocidad máxima de la calle, más 22,5 s si termina en un semáforo. Ese 80 % sale de un estudio del CiDS UDP en Plaza Baquedano (2026), y los 22,5 s, de la fórmula de demora uniforme de Webster para un ciclo de 90 s. Son tiempos sin congestión: en hora punta pueden ser cerca de un 50 % mayores.

## Qué hay en el repositorio

```
desvio/
├── app/        La app web: Next.js, MapLibre y Supabase (cuentas y lugares)
│   ├── src/components/   Panel, mapa, cuenta y la pantalla principal
│   ├── src/workers/      Dijkstra, ajuste de paradas y medición de rutas
│   ├── src/lib/          Buscador de direcciones, enlaces, ruta de referencia
│   ├── public/data/      La red y el riesgo ya calculados (grafo.bin, hex.bin, nodos.bin, meta.json)
│   └── supabase/         Esquema de la base de datos (tablas con seguridad por usuario)
└── pipeline/   Python: arma la red, calcula el riesgo, evalúa el modelo y exporta los datos que usa la app
```

La evaluación completa del modelo (300 viajes de prueba, jornadas de reparto simuladas, validación de la capa delictual) está en el informe final.

## Fuentes y límites

- Red vial: © OpenStreetMap. Mapa base: OpenFreeMap. Direcciones: Photon (komoot), con Nominatim de respaldo.
- Siniestros: CONASET. Robos: STOP Carabineros.
- Los datos de delitos son robos *registrados*: no incluyen los que no se denuncian.
- El modelo no considera giros ni congestión por calle, y las cifras de siniestros y robos son históricas: no predicen lo que pasará en un día en particular.
- La ruta morada usa el servidor público de demostración de OSRM, que puede no responder; si falla, el resto de la app sigue funcionando.
