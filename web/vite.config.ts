import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // in development the API runs under `wrangler dev` on 8787
  server: { proxy: { '/api': 'http://localhost:8787' } },
})
