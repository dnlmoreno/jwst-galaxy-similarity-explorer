import { LINKS, PROJECT } from './credits'

// La mención al DJA va enlazada DENTRO del párrafo, no como un link suelto aparte.
const PHRASE = 'DAWN JWST Archive'

// El párrafo lleva `{n}` y `{dim}`, rellenados con lo que sirve la app AHORA (manifest real) — no
// hardcodeados, para no desincronizarse si cambia el bundle. Sin manifest cae a un texto sin cifras:
// decir un número equivocado es peor que no decirlo.
function texto(man) {
  const b = PROJECT.blurb
  if (!man) return b.replace('{n} galaxies', 'the galaxies').replace('a {dim}-dimensional', 'a shared')
  const dim = man.spaces?.[man.default_encoder] ?? Object.values(man.spaces || {})[0]
  return b.replace('{n}', man.n_objects.toLocaleString('en')).replace('{dim}', String(dim))
}

export default function Blurb({ className, man = null }) {
  const t = texto(man)
  const i = t.indexOf(PHRASE)
  if (i < 0 || !LINKS.dja) return <p className={className}>{t}</p>
  return (
    <p className={className}>
      {t.slice(0, i)}
      <a href={LINKS.dja} target="_blank" rel="noreferrer">{PHRASE}</a>
      {t.slice(i + PHRASE.length)}
    </p>
  )
}
