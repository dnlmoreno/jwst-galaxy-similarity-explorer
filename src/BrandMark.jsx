// Marca: un segmento hexagonal del espejo primario de JWST, con dos hexágonos vecinos insinuados.
// Único guiño formal al instrumento — no se repite como motivo decorativo en el resto de la interfaz.
export default function BrandMark() {
  const hex = (cx, cy, r) =>
    Array.from({ length: 6 }, (_, i) => {
      const a = (Math.PI / 3) * i - Math.PI / 2
      return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`
    }).join(' ')

  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <polygon points={hex(12, 9.6, 6.2)} fill="currentColor" fillOpacity=".16"
               stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <polygon points={hex(6.6, 18.4, 4.4)} fill="none"
               stroke="currentColor" strokeWidth="1.1" strokeOpacity=".5" strokeLinejoin="round" />
      <polygon points={hex(17.4, 18.4, 4.4)} fill="none"
               stroke="currentColor" strokeWidth="1.1" strokeOpacity=".5" strokeLinejoin="round" />
    </svg>
  )
}
