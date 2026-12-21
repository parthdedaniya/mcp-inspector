import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

const dir = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages project site: https://parthdedaniya.github.io/mcp-inspector/
  base: '/mcp-inspector/',
  plugins: [react(), tailwindcss()],
  build: {
    // Entry is app.html so the built index.html can live at the repo root
    // (GitHub Pages serves main/ root) next to the React source.
    rollupOptions: { input: path.resolve(dir, 'app.html') },
  },
  resolve: {
    alias: {
      '@': path.resolve(dir, './src'),
    },
  },
})
