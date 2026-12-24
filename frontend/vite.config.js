import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    build: { outDir: '../backend/public', emptyOutDir: true },
    server: {
        fs: { allow: ['..'] }, // labels.json is shared with the backend
        port: 5173,
        // The Host header stays as it is, because the server rejects requests from other sites.
        proxy: { '/api': 'http://localhost:5000', '/socket.io': { target: 'http://localhost:5000', ws: true } },
    },
});
