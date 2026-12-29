import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { nexusDevCompanionPlugin } from './companion/nexus-runner/viteDevPlugin.mjs';

export default defineConfig({
  plugins: [react(), nexusDevCompanionPlugin()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          minSize: 20000,
          groups: [
            { name: 'vendor-highlight', test: /node_modules[\\/]highlight\.js/ },
            { name: 'vendor-markdown', test: /node_modules[\\/](marked|dompurify)/ },
            { name: 'vendor-yaml', test: /node_modules[\\/]js-yaml/ },
            { name: 'vendor-crypto', test: /node_modules[\\/]crypto-js/ },
            { name: 'vendor-react', test: /node_modules[\\/]react/ },
            { name: 'vendor-ui', test: /node_modules[\\/](lucide-react|react-virtuoso)/ },
          ],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    testTimeout: 15000,
  },
});
