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
          'mcp-stdio-runner': resolve('src/main/mcp-stdio-runner.ts'),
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
        },
      },
    },
    plugins: [react()],
  },
});
