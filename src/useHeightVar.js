import { useEffect } from 'react'

// Publica la altura de un elemento como variable CSS en :root (p.ej. --bar-h: 58px) y la mantiene
// al día si el elemento cambia de alto (la barra se parte en dos filas en pantallas angostas). La
// usan los elementos fijos que van debajo, para no quedar tapados. `deps`: cuándo volver a buscar
// el elemento (si se monta después, como la barra, que espera al manifest).
export function useHeightVar(ref, name, deps = []) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement.style
    const set = () => root.setProperty(name, `${el.offsetHeight}px`)
    const ro = new ResizeObserver(set)
    ro.observe(el)
    set()
    return () => { ro.disconnect(); root.removeProperty(name) }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
}
