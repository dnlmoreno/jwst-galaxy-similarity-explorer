/**
 * Créditos: fuente única para la portada y el panel "About". Mismo equipo, misma financiación
 * y misma licencia que el hermano interno `galaxy-twin-finder` — es el mismo paper y el mismo
 * modelo, solo que servido en el navegador en lugar de con un backend. Solo cambian el título
 * y la reseña (adaptada a lo que ESTE explorador hace: búsqueda cliente, no etiquetado).
 *
 * Bloques vacíos (FUNDING, LINKS.repo/paper, LICENSE.url) simplemente no se renderizan — no
 * hay repo público todavía, así que no se inventa una URL.
 */

export const PROJECT = {
  title: 'JWST Galaxy Similarity Explorer',
  tagline: 'Similarity search for galaxies in a learned latent space',
  // `{n}` y `{dim}` los rellena <Blurb> desde el manifest servido, para no desincronizarse si
  // cambia el bundle. La mención al DAWN JWST Archive la enlaza <Blurb> dentro del párrafo.
  blurb:
    'JWST Galaxy Similarity Explorer provides an interactive view of a representation space '
    + 'learned from JWST observations. Our cross-modal model is pre-trained without morphology '
    + 'labels using paired JWST imaging and NIRSpec spectroscopy from the DAWN JWST Archive. The '
    + 'trained image encoder is then applied to the wider imaging catalog, placing {n} galaxies '
    + 'in a {dim}-dimensional latent space. Select a galaxy to retrieve its nearest observational '
    + 'analogues, ranked by embedding similarity, and view them as images or as spectra. Results '
    + 'can be filtered by redshift, stellar mass, star formation rate, dust attenuation, field, '
    + 'morphology and the availability of NIRSpec spectroscopy.',
}

/** `affil` indexa INSTITUTIONS por `id`. */
export const AUTHORS = [
  { name: 'Daniel Moreno-Cartagena', affil: ['mingal'], url: 'https://dnlmoreno.github.io/' },
  { name: 'Guillermo Cabrera-Vives', affil: ['mingal'], url: 'https://fi.udec.cl/academicos/guillermo-cabrera-v/' },
  { name: 'Rodrigo Herrera-Camus', affil: ['mingal'], url: 'https://sites.google.com/view/rhcudec/home' },
  { name: 'Monserrat Martínez-Marín', affil: [], url: 'https://www.linkedin.com/in/monserrat-martinez-marin-845105279/' },
  { name: 'Francisco Förster', affil: [], url: 'https://fforster.github.io/' },
]

export const INSTITUTIONS = [
  {
    id: 'mingal',
    name: 'Millennium Nucleus for Galaxies (MINGAL)',
    short: 'MINGAL',
    url: 'https://nucleomingal.cl/',
    logo: 'logos/mingal.png',
  },
]

export const FUNDING = ''

export const LINKS = {
  repo: '',   // sin repo público todavía
  paper: '',  // DOI o arXiv cuando exista
  dja: 'https://dawn-cph.github.io/dja/',
}

export const LICENSE = {
  name: 'MIT',
  url: '',   // se completa cuando el repo tenga un remoto público (el archivo LICENSE ya existe)
}

/**
 * El paper aún no está enviado. Mientras `bibtex` esté vacío, el About muestra `note` en su lugar;
 * en cuanto haya BibTeX, se pone acá y el aviso de "en preparación" se reemplaza solo.
 */
export const CITATION = {
  note: 'A paper describing this work is in preparation. Citation details will be added here once published.',
  bibtex: '',
}

/**
 * Buscar este objeto en el DAWN JWST Archive.
 *
 * Espectro — por CLAVE: la tabla NIRSpec del DJA es buscable, y nuestra clave de extracción
 * msaexp (p.ej. `capers-cos07-v4_prism-clear_6368_37431`, ver Spectrum.jsx → `block.file`)
 * calza con exactamente una fila. Imagen — por COORDENADA: el DJA sirve la imagen como mosaicos,
 * no por objeto, así que no hay id que usar; el cutout de grizli renderiza el stamp real de JWST
 * para un RA/Dec (a diferencia de un visor genérico, que mostraría cielo vacío en estos campos
 * profundos). `size` en arcsec.
 */
export function djaSpectrum(file) {
  return `https://s3.amazonaws.com/msaexp-nirspec/extractions/nirspec_public_v4.4.html?search=${encodeURIComponent(file)}`
}
export function djaCutout(ra, dec, size = 4) {
  return `https://grizli-cutout.herokuapp.com/thumb?ra=${ra}&dec=${dec}&size=${size}`
}

/**
 * Mapa interactivo del DJA centrado en el objeto. Publicado por campo, pero solo para un
 * subconjunto: GOODS-S/N y UDS existen en esa ruta; EGS y COSMOS no están publicados ahí (403).
 */
const DJA_MAP_SLUG = { goodss: 'gds', goodsn: 'gdn', uds: 'uds' }
export function djaMap(field, ra, dec, zoom = 8) {
  const slug = DJA_MAP_SLUG[field]
  return slug
    ? `https://s3.amazonaws.com/grizli-v2/ClusterTiles/Map/${slug}/jwst.html?coord=${ra},${dec}&zoom=${zoom}`
    : null
}
