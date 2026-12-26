import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: { index: resolve('src/main/index.ts'), vrm: resolve('src/vrm/standalone.ts') },
        // 공유 코드도 두 진입점과 같은 폴더에 두어 __dirname 기준 경로를 유지한다.
        output: { chunkFileNames: '[name]-[hash].js' },
      },
    },
  },
  preload: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve('src/main/preload.ts'),
          vrm: resolve('src/vrm/preload.ts'),
          approval: resolve('src/approval/preload.ts'),
          computerUse: resolve('src/computerUse/preload.ts'),
        },
      },
    },
  },
  renderer: {
    root: 'app',
    resolve: { alias: { '~': resolve(__dirname, 'app') } },
    build: {
      rolldownOptions: {
        input: {
          index: resolve('app/index.html'),
          vrm: resolve('app/vrm.html'),
          pointingRing: resolve('app/pointingRing.html'),
          approval: resolve('app/approval.html'),
          computerUse: resolve('app/computerUse.html'),
        },
      },
    },
    plugins: [tailwindcss(), react()],
  },
});
