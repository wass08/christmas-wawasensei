// LAN preview over HTTPS (WebGPU needs a secure context on non-localhost origins).
// Self-signed cert in .cert/ (gitignored). Run: npx vite --config vite.lan.config.js
import { readFileSync } from 'node:fs';
export default {
  build: { target: 'esnext' },
  server: {
    host: '0.0.0.0', port: 5196, strictPort: true,
    https: { key: readFileSync(new URL('./.cert/key.pem', import.meta.url)), cert: readFileSync(new URL('./.cert/cert.pem', import.meta.url)) },
  },
};
