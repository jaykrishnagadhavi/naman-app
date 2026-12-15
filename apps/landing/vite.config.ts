import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import { assertProductionClientEnv } from '../../packages/shared/src/env';

function productionEnvGuardPlugin(mode: string, appDir: string): Plugin {
  return {
    name: 'abraino-prod-env-guard-landing',
    configResolved(config) {
      if (config.command === 'build' && mode === 'production') {
        const merged = { ...loadEnv(mode, appDir, ''), ...process.env };
        assertProductionClientEnv(merged, {
          appName: 'landing',
          requireEmailAuthDisabled: false,
          requirePaymentsDisabled: false,
          requireVideoDisabled: true,
        });
      }
    },
  };
}

function generateSeoFilesPlugin(rootDomain: string): Plugin {
  const cleanDomain = (rootDomain || 'abrainoconscious.com')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  const baseUrl = `https://${cleanDomain}`;

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseUrl}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>${baseUrl}/privacy</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>${baseUrl}/terms</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>${baseUrl}/refund-policy</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>${baseUrl}/support</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>
</urlset>
`;

  const robotsTxt = `User-agent: *
Allow: /
Disallow: /preview
Disallow: /design-system

Sitemap: ${baseUrl}/sitemap.xml
`;

  const notFoundHtml = `<!DOCTYPE html>
<html lang="en" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>404 — Page Not Found | ABrainoConscious</title>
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
      <h1>Page Not Found</h1>
      <p>The page you requested does not exist on ${cleanDomain}. Check the web address or return to the homepage.</p>
      <a href="/">Return Home</a>
    </main>
  </body>
</html>
`;

  return {
    name: 'abraino-seo-assets',
    configureServer(server) {
      server.middlewares.use('/sitemap.xml', (_req, res) => {
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.end(sitemapXml);
      });
      server.middlewares.use('/robots.txt', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(robotsTxt);
      });
    },
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      if (fs.existsSync(distDir)) {
        fs.writeFileSync(path.join(distDir, 'sitemap.xml'), sitemapXml, 'utf8');
        fs.writeFileSync(path.join(distDir, 'robots.txt'), robotsTxt, 'utf8');
        fs.writeFileSync(path.join(distDir, '404.html'), notFoundHtml, 'utf8');
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, __dirname, '');
  if (command === 'build' && mode === 'production') {
    const merged = { ...env, ...process.env };
    assertProductionClientEnv(merged, {
      appName: 'landing',
      requireEmailAuthDisabled: false,
      requirePaymentsDisabled: false,
      requireVideoDisabled: true,
    });
    // Landing never executes Razorpay Checkout; strip public Key ID before Vite serializes import.meta.env
    process.env.VITE_RAZORPAY_KEY_ID = '';
  }
  const rootDomain = env.VITE_ROOT_DOMAIN || process.env.VITE_ROOT_DOMAIN || 'abrainoconscious.com';

  return {
    plugins: [react(), generateSeoFilesPlugin(rootDomain), productionEnvGuardPlugin(mode, __dirname)],
    optimizeDeps: {
      entries: [
        'index.html',
        'src/main.tsx',
        'src/components/LandingBelowFold.tsx',
        'src/components/NotifyMeDialog.tsx',
        'src/pages/LandingLegalPages.tsx',
      ],
    },
    server: {
      port: 5175,
      host: true,
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-router-dom', 'react-helmet-async'],
            'vendor-query': ['@tanstack/react-query'],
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
