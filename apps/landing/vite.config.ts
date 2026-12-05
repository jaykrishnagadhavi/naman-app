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
          requireEmailAuthDisabled: true,
          requirePaymentsDisabled: true,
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
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const rootDomain = env.VITE_ROOT_DOMAIN || process.env.VITE_ROOT_DOMAIN || 'abrainoconscious.com';

  return {
    plugins: [react(), generateSeoFilesPlugin(rootDomain), productionEnvGuardPlugin(mode, __dirname)],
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
