import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the website runs on port 5180 and passes /api calls
// to the server on port 8790.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    open: true,
    proxy: { '/api': { target: 'http://localhost:8790', changeOrigin: true } },
  },
});
