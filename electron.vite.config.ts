import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/preload/controller.ts'),
          viewport: resolve('src/preload/viewport.ts'),
          narration: resolve('src/preload/narration.ts'),
        },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/renderer/controller/index.html'),
          viewport: resolve('src/renderer/viewport/index.html'),
          narration: resolve('src/renderer/narration/index.html'),
        },
      },
    },
    plugins: [react()],
  },
});
