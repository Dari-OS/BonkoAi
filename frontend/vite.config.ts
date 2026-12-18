import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, decodeURIComponent(new URL('.', import.meta.url).pathname), 'VITE_');
  return {
  define: {
    'import.meta.env.VITE_API_BASE_URL': JSON.stringify(env.VITE_API_BASE_URL || '/api/v1'),
    'import.meta.env.VITE_BONKO_BASE_URL': JSON.stringify(env.VITE_BONKO_BASE_URL || '/bonko'),
    'import.meta.env.VITE_USE_MOCKS': JSON.stringify(env.VITE_USE_MOCKS || 'false'),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': decodeURIComponent(new URL('./src', import.meta.url).pathname),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8788', changeOrigin: true },
      '/bonko': {
        target: env.VITE_BONKO_PROXY_TARGET || 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
        rewrite: (path) => path.replace(/^\/bonko/, ''),
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/livekit-client')) return 'livekit';
          if (
            id.includes('node_modules/xstate') ||
            id.includes('node_modules/@xstate') ||
            id.includes('node_modules/zustand')
          ) {
            return 'state';
          }
          if (
            id.includes('node_modules/i18next') ||
            id.includes('node_modules/react-i18next')
          ) {
            return 'i18n';
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/')
          ) {
            return 'react';
          }
          return undefined;
        },
      },
    },
  },
  };
});
