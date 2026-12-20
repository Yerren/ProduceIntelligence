import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite' 
import pdfThumbnail from './vite-plugins/pdfThumbnail.js'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // The deployed games can't score drawings without Turnstile's site key (see README), so a build
  // without it stops here rather than going out broken. `npm run dev:worker` (mode "worker") only
  // runs on localhost, where the test key stands in for it.
  const { turnstileSiteKey } = JSON.parse(readFileSync('public-keys.json', 'utf8'))
  if (command === 'build' && mode !== 'worker' && !turnstileSiteKey) {
    throw new Error('turnstileSiteKey is not set: put the Turnstile site key in public-keys.json (see README)')
  }
  return {
    plugins: [
      react(),
      tailwindcss(), 
      pdfThumbnail(),
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react-router'], 
    },
  }
})
