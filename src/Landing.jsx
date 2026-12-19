import { useEffect, useMemo, useState } from 'react'
import { useGalaxyImage } from './useGalaxyImage'
import BrandMark from './BrandMark'
import Blurb from './Blurb'
import About from './About'
import { AUTHORS, INSTITUTIONS, LICENSE, LINKS, PROJECT } from './credits'

// Tamaño de cada celda del muro — DEBE coincidir con `.wall` en styles.css (minmax(88px,…) +
// grid-auto-rows:88px + 2px de gap) para que el conteo dinámico de abajo calce con lo que el
// CSS realmente dibuja.
const TILE_PX = 90

// Fisher–Yates sobre una copia: un muro distinto cada vez que se entra a la portada, sin tocar
// el array de oids que usa el resto de la app.
function sample(arr, n) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a.slice(0, n)
}

// El grid ubica las celdas en orden de aparición en el DOM, y el navegador las PIDE más o menos en
// ese mismo orden (con el límite de conexiones simultáneas, terminan de cargar en oleadas según ese
// orden) — el resultado es un barrido visible de arriba-izquierda hacia abajo-derecha, que se ve
// como una carga "en fila" en vez de aparecer de a poco por toda la pantalla. `order` (CSS) separa
// la POSICIÓN visual del orden de pedido/llegada, sin tocar cuándo se pide cada imagen. Un hash del
// oid (no Math.random) para que la posición de cada celda sea estable entre renders, no salte.
function hashOrder(oid) {
  let h = 0
  for (let i = 0; i < oid.length; i++) h = (h * 31 + oid.charCodeAt(i)) | 0
  return h & 0xffff
}

// Cuántas celdas hacen falta para llenar la pantalla ENTERA, para cualquier tamaño de ventana —
// antes era un número fijo (220) que alcanzaba en laptops pero dejaba una franja vacía abajo en
// monitores altos/anchos. Un 25% de margen absorbe que `minmax(88px,1fr)` estira las columnas
// (menos columnas reales que la estimación ingenua), y el sobrante simplemente no se ve: `.landing`
// tiene `overflow:hidden`.
function tilesNeeded() {
  const cols = Math.ceil(window.innerWidth / TILE_PX)
  const rows = Math.ceil(window.innerHeight / TILE_PX)
  return Math.ceil(cols * rows * 1.25)
}

// Ajusta el muro existente a `needed` celdas SIN redescartar lo que ya está montado: de más,
// recorta (cero pedidos nuevos); de menos, agrega solo la diferencia, tomada de oids que el
// muro todavía no está usando (nunca repite una misma galaxia dos veces en el muro).
function growOrShrinkWall(prev, pool, needed) {
  if (prev.length >= needed) return prev.slice(0, needed)
  const have = new Set(prev)
  const rest = pool.filter((o) => !have.has(o))
  return [...prev, ...sample(rest, needed - prev.length)]
}

// Una celda del muro. Sus imágenes no urgen (`background`, ver ranges.js); si una falla, queda vacía.
function WallTile({ oid }) {
  const { url } = useGalaxyImage('rgb', oid, true)
  const style = { order: hashOrder(oid) }
  return url ? <img src={url} alt="" decoding="async" style={style} /> : <div style={style} />
}

// Portada: el fondo es un muro de galaxias REALES del catálogo (no una textura), apagado con una
// viñeta para que el texto central siga siendo legible sin importar qué stamps caigan ahí. Mismos
// autores/institución/licencia que `galaxy-twin-finder` (mismo paper, mismo equipo) — ver credits.js.
export default function Landing({ man, oids, cols, onEnter }) {
  // Del catálogo ETIQUETADO (morphology_name > 0 = tiene clasificación morfológica), no de
  // cualquier fila: una muestra uniforme del pool completo cae sobre todo en objetos débiles o
  // sin clasificar, y el muro deja de leerse como "galaxias reales" para leerse como ruido.
  const labeledOids = useMemo(() => {
    if (!oids) return []
    if (!cols?.morphology_name) return oids
    const v = cols.morphology_name.data, out = []
    for (let i = 0; i < oids.length; i++) if (v[i] > 0) out.push(oids[i])
    return out.length ? out : oids
  }, [oids, cols])
  // El muro CRECE o se RECORTA con el resize (incluido el zoom del navegador, que es un resize
  // del viewport en px CSS) — nunca se vuelve a samplear entero. Antes cada resize pedía un
  // sample() nuevo de 300+ oids AL AZAR, es decir 300+ imágenes nuevas por evento; un gesto de
  // zoom dispara resize varias veces seguidas, así que se acumulaban miles de pedidos de imagen
  // en la cola de la conexión — eso es lo que hacía "lento para siempre" al muro Y dejaba sin
  // cupo de conexión a las imágenes del explorer si se entraba justo después. Ahora un resize
  // solo agrega las celdas que faltan (imágenes nuevas, pocas) o recorta las que sobran (ninguna
  // petición nueva) — las que ya están montadas conservan su <img> y no se vuelven a pedir.
  const [wall, setWall] = useState([])
  useEffect(() => {
    if (!labeledOids.length) return
    setWall((prev) => growOrShrinkWall(prev, labeledOids, tilesNeeded()))
  }, [labeledOids])
  useEffect(() => {
    if (!labeledOids.length) return
    let t
    const onResize = () => {
      clearTimeout(t)
      t = setTimeout(() => setWall((prev) => growOrShrinkWall(prev, labeledOids, tilesNeeded())), 400)
    }
    window.addEventListener('resize', onResize)
    return () => { clearTimeout(t); window.removeEventListener('resize', onResize) }
  }, [labeledOids])
  const [showAbout, setShowAbout] = useState(false)
  const [aboutFocus, setAboutFocus] = useState(null)
  const withLogo = INSTITUTIONS.filter((it) => it.logo)
  const [titleFirst, ...titleRest] = PROJECT.title.split(' ')

  return (
    <div className="landing">
      <div className="wall" aria-hidden="true">
        {wall.map((oid) => (
          <WallTile key={oid} oid={oid} />
        ))}
      </div>

      <div className="landing-inner">
        <BrandMark />
        <h1>{titleFirst}<br />{titleRest.join(' ')}</h1>
        <p className="tagline">{PROJECT.tagline}</p>
        <p className="scale">
          {man ? `${man.n_objects.toLocaleString('en')} JWST galaxies` : 'loading catalog…'}
          {man && <> · <code>{man.version}</code></>}
        </p>

        <Blurb className="blurb" man={man} />

        <div className="enter-row">
          <button className="primary enter" onClick={onEnter}>
            Open the explorer
            <svg width="15" height="11" viewBox="0 0 15 11" aria-hidden="true">
              <path d="M1 5.5h12M9 1.5l4 4-4 4" stroke="currentColor" strokeWidth="1.6"
                    strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </svg>
          </button>
        </div>

        {AUTHORS.length > 0 && (
          <section className="credits">
            <h2 className="credits-title">Authors</h2>
            <p className="authors">
              {AUTHORS.map((a, i) => (
                <span key={a.name}>
                  {a.url
                    ? <a href={a.url} target="_blank" rel="noreferrer" className="author-link">{a.name}</a>
                    : a.name}
                  {i < AUTHORS.length - 1 && ', '}
                </span>
              ))}
            </p>
          </section>
        )}

        {withLogo.length > 0 && (
          <section className="orgs" aria-label="Institutions">
            {withLogo.map((it) => {
              const body = <img src={it.logo} alt={it.name} />
              return it.url
                ? <a key={it.id} href={it.url} target="_blank" rel="noreferrer" className="org" title={it.name}>{body}</a>
                : <span key={it.id} className="org" title={it.name}>{body}</span>
            })}
          </section>
        )}

        <nav className="landing-links">
          <button className="linkish" onClick={() => { setAboutFocus(null); setShowAbout(true) }}>About</button>
          <span aria-hidden="true">·</span>
          <button className="linkish" onClick={() => { setAboutFocus('citation'); setShowAbout(true) }}>How to cite</button>
          {LINKS.dja && <><span aria-hidden="true">·</span>
            <a href={LINKS.dja} target="_blank" rel="noreferrer">DAWN JWST Archive</a></>}
          {LINKS.repo && <><span aria-hidden="true">·</span>
            <a href={LINKS.repo} target="_blank" rel="noreferrer">GitHub</a></>}
          {LICENSE.name && <><span aria-hidden="true">·</span>
            {LICENSE.url
              ? <a href={LICENSE.url} target="_blank" rel="noreferrer">{LICENSE.name} license</a>
              : <span>{LICENSE.name} license</span>}
          </>}
        </nav>
      </div>

      {showAbout && <About man={man} onClose={() => setShowAbout(false)} focus={aboutFocus} />}
    </div>
  )
}
