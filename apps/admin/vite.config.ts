import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import { assertProductionClientEnv } from '../../packages/shared/src/env';

function productionEnvGuardPlugin(mode: string, appDir: string): Plugin {
  return {
    name: 'abraino-prod-env-guard-admin',
    configResolved(config) {
      if (config.command === 'build' && mode === 'production') {
        const merged = { ...loadEnv(mode, appDir, ''), ...process.env };
        assertProductionClientEnv(merged, {
          appName: 'admin',
          requireEmailAuthDisabled: false,
          requirePaymentsDisabled: false,
          requireVideoDisabled: true,
        });
      }
    },
  };
}

function static404Plugin(): Plugin {
  const html = `<!DOCTYPE html>
<html lang="en" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>404 — Page Not Found | ABrainoConscious Studio</title>
    <style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#040C0E;color:#E1E8EA;font-family:Verdana,Geneva,Tahoma,sans-serif;padding:24px;text-align:center}
      .card{max-width:460px;background:#081619;border:1px solid #1A373E;border-radius:16px;padding:36px 28px}
      .code{font-size:56px;font-weight:700;color:#F5871F;margin:0 0 8px}
      h1{font-size:22px;color:#F8FAFA;margin:0 0 12px}
      p{font-size:13px;line-height:1.6;color:#98AAB0;margin:0 0 24px}
      a{display:inline-block;background:#F5871F;color:#000;font-weight:700;font-size:13px;padding:10px 20px;border-radius:10px;text-decoration:none}
      a:hover{background:#FF9E3B}
    </style>
  </head>
  <body>
    <main class="card">
      <p class="code">404</p>
      <h1>Resource Not Found</h1>
      <p>The requested route or file was not found in the Management Studio.</p>
      <a href="/">Go to Studio</a>
    </main>
  </body>
</html>
`;
  return {
    name: 'abraino-static-404-admin',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      if (fs.existsSync(distDir)) {
        fs.writeFileSync(path.join(distDir, '404.html'), html, 'utf8');
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  if (command === 'build' && mode === 'production') {
    const merged = { ...loadEnv(mode, __dirname, ''), ...process.env };
    assertProductionClientEnv(merged, {
      appName: 'admin',
      requireEmailAuthDisabled: false,
      requirePaymentsDisabled: false,
      requireVideoDisabled: true,
    });
    // Admin Studio never executes Razorpay Checkout; strip public Key ID before Vite serializes import.meta.env
    process.env.VITE_RAZORPAY_KEY_ID = '';
  }
  return {
    plugins: [react(), static404Plugin(), productionEnvGuardPlugin(mode, __dirname)],
    server: {
      port: 5174,
      host: true,
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('@tiptap') || id.includes('prosemirror')) return 'vendor-editor';
            if (id.includes('hls.js')) return 'vendor-hls';
            if (id.includes('@dnd-kit')) return 'vendor-dnd';
            if (id.includes('tus-js-client')) return 'vendor-tus';
            if (id.includes('@supabase')) return 'vendor-supabase';
            if (id.includes('@tanstack')) return 'vendor-query';
            if (id.includes('@radix-ui')) return 'vendor-radix';
            if (id.includes('react-dom') || id.includes('react-router')) return 'vendor-react';
          },
        },
      },
    },
    resolve: {
      alias: {
        '@abrainoconscious/ui': path.resolve(__dirname, '../../packages/ui/src'),
        '@abrainoconscious/shared': path.resolve(__dirname, '../../packages/shared/src'),
      },
    },
  };
});

