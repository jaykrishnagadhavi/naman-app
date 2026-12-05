import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { assertProductionClientEnv } from '../../packages/shared/src/env';

function productionEnvGuardPlugin(mode: string, appDir: string): Plugin {
  return {
    name: 'abraino-prod-env-guard-admin',
    configResolved(config) {
      if (config.command === 'build' && mode === 'production') {
        const merged = { ...loadEnv(mode, appDir, ''), ...process.env };
        assertProductionClientEnv(merged, {
          appName: 'admin',
          requireEmailAuthDisabled: true,
          requirePaymentsDisabled: true,
          requireVideoDisabled: true,
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), productionEnvGuardPlugin(mode, __dirname)],
  server: {
    port: 5174,
    host: true,
  },
  build: {
    sourcemap: false,
  },
  resolve: {
    alias: {
      '@abrainoconscious/ui': path.resolve(__dirname, '../../packages/ui/src'),
      '@abrainoconscious/shared': path.resolve(__dirname, '../../packages/shared/src'),
    },
  },
}));

