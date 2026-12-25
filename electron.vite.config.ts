import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    root: 'app',
    resolve: { alias: { '~': resolve(__dirname, 'app') } },
    build: { rolldownOptions: { input: resolve(__dirname, 'app/index.html') } },
    plugins: [tailwindcss(), react()],
  },
});
