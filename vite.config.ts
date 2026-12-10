import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Two entry points: the landing page ships no framework JS; the editor is a separate SPA.
export default defineConfig({
  plugins: [react()],
  // Relative asset URLs so the same build serves from a domain root or a GitHub Pages project path.
  base: './',
  // Shown in the library footer so a phone still running a cached build can be told apart from the latest deploy.
  define: { __APP_VERSION__: JSON.stringify((process.env.GITHUB_SHA ?? 'dev').slice(0, 7)) },
  build: {
    target: 'es2022',
    rolldownOptions: {
      input: { main: r('./index.html'), app: r('./app/index.html') },
      // MapLibre changes far less often than app code; its own chunk stays cached across deploys.
      output: { codeSplitting: { groups: [{ name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ }] } },
    },
    chunkSizeWarningLimit: 1200,
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
