import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
// base relativa → GitHub Pages bajo /<repo>/ sin tocar nada. Los assets pesados (imágenes,
// espectros) NO se vigilan: son cientos de miles de archivos y colapsarían el watcher (inotify).
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { host: '0.0.0.0', port: 5180, watch: { ignored: ['**/public/assets/**'] } },
})
