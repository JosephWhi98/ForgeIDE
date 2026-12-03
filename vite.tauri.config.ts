import { defineConfig } from 'vite'
import { resolve } from 'path'

// Builds the renderer on its own for the Tauri shell (the Electron build uses electron.vite.config.ts).
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  clearScreen: false,
  server: { port: 5199, strictPort: true },
  build: {
    outDir: resolve(__dirname, 'dist-web'), emptyOutDir: true, target: 'safari15', chunkSizeWarningLimit: 10000,
    // popout.html: a terminal or file in its own window (Tauri only)
    rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html'), popout: resolve(__dirname, 'src/renderer/popout.html') } }
  }
})
