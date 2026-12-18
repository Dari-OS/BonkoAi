import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const tokenOrigin = 'http://127.0.0.1:8788'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: tokenOrigin,
        changeOrigin: true,
      },
    },
  },
})
