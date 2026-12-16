import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Le serveur de dev est visible via un proxy (aperçu hébergé, tunnel, etc.).
    // Sans cette liste, Vite répond 403 « Blocked request. This host is not allowed. »
    // et l'aperçu reste noir.
    allowedHosts: true,
    // HMR : on laisse Vite déduire le port/host depuis la page. Forcer
    // clientPort=443 cassait le web socket derrière un accès en HTTP simple.
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
  },
  build: {
    // three.js + le chargeur GLTF dépassent 500 kB minifiés : c'est attendu.
    chunkSizeWarningLimit: 900,
    // Le WASM est importé par URL (`sculta-3d/wasm?url`) : Vite l'émet une
    // seule fois dans dist/assets/ (plus de copie en double).
  },
});
