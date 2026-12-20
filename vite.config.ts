import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 550,
    modulePreload: {
      resolveDependencies: (_filename, deps) =>
        deps.filter(
          (d) =>
            !/(^|\/)(three|ClientAtelier|SpecialistDesk|AdminConsole|BillingAndConsultModals|LegalSupportModal|AuthModal|NotFoundView)/.test(
              d
            )
        ),
    },
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          gsap: ['gsap', 'lenis'],
        },
      },
    },
  },
});
