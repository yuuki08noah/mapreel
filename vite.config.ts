import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Two entry points: the landing page ships no framework JS; the editor is a separate SPA.
export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { main: r('./index.html'), app: r('./app/index.html') },
    },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
