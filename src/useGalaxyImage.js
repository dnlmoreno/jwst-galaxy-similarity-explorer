import { useEffect, useState } from 'react'
import { loadImage } from './engine'

// La imagen de una galaxia (`rgb` o `bands`): {url, failed}. `url` es undefined mientras baja; al
// cambiar de galaxia no se muestra la anterior.
export function useGalaxyImage(kind, oid, background = false) {
  const [state, setState] = useState({})
  useEffect(() => {
    let alive = true
    loadImage(kind, oid, { background }).then(
      (url) => alive && setState({ oid, url }),
      (e) => { console.error(`${kind} image of ${oid}:`, e); if (alive) setState({ oid, failed: true }) })
    return () => { alive = false }
  }, [kind, oid, background])
  return state.oid === oid ? state : {}
}
