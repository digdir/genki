import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';
import { noPdfjs } from '../../scripts/vite-pdfjs';

export default defineConfig({
  plugins: [react(), noPdfjs()],
  resolve: { conditions: ['source', ...defaultClientConditions] },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  publicDir: false,
  build: {
    lib: {
      entry: 'src/assembly/index.ts',
      formats: ['es'],
      fileName: () => 'assembly.js',
      cssFileName: 'assembly',
    },
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
    assetsInlineLimit: () => true,
    emptyOutDir: true,
    reportCompressedSize: false,
  },
});
