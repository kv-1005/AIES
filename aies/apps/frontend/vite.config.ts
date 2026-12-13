import react from '@vitejs/plugin-react';
import type { ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';

const DEV_API_GATEWAY_TARGET =
  process.env.VITE_DEV_PROXY_TARGET ??
  'https://24b55tw754.execute-api.ap-southeast-2.amazonaws.com';

function createDevGatewayProxy(): ProxyOptions {
  return {
    target: DEV_API_GATEWAY_TARGET,
    changeOrigin: true,
    secure: true,
    configure: (proxy) => {
      proxy.on('proxyReq', (proxyReq) => {
        // Browsers send Origin: http://localhost:5173 on same-origin POSTs.
        // Strip localhost Origin in dev proxy only so production CORS remains strict.
        const origin = proxyReq.getHeader('origin');
        if (typeof origin === 'string' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
          proxyReq.removeHeader('origin');
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': createDevGatewayProxy(),
      '/oauth': createDevGatewayProxy(),
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/__tests__/setup.ts'],
  },
});
