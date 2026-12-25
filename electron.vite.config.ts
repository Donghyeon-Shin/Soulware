import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: { index: resolve('src/main/index.ts'), vrm: resolve('src/main/vrm.ts') },
      },
    },
  },
  preload: {},
  renderer: {
    root: 'app',
    resolve: { alias: { '~': resolve(__dirname, 'app') } },
    build: {
      rolldownOptions: {
        input: { index: resolve('app/index.html'), vrm: resolve('app/vrm.html') },
      },
    },
    plugins: [tailwindcss(), react()],
  },
});
