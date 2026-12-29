import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

export default defineConfig({
  plugins: [vue()],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    outDir: resolve(__dirname, '../extension'),
    emptyOutDir: false,
    cssCodeSplit: false,
    lib: {
      entry: resolve(__dirname, 'main.js'),
      name: 'ReceiptPanel',
      formats: ['iife'],
      fileName: () => 'panel.js',
    },
    rollupOptions: {
      output: {
        assetFileNames: 'panel[extname]',
      },
    },
  },
});
