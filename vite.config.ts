import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

/** `vite --mode demo`: the same page, started from src/demo/main.ts with a "this is a demo" banner. */
const demoPage: Plugin = {
  name: 'demo-page',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => {
      const banner = readFileSync(new URL('./src/demo/banner.html', import.meta.url), 'utf8');
      const page = html
        .replace('<title>Parcel Tracker</title>', '<title>Parcel Tracker demo</title>')
        .replace('<div id="app"></div>', `${banner}<div id="app"></div>`)
        .replace('/src/main.ts', '/src/demo/main.ts');
      if (!page.includes('/src/demo/main.ts') || !page.includes(banner)) throw new Error('index.html changed: update demoPage');
      return page;
    },
  },
};

export default defineConfig(({ mode }) => ({
  // './' keeps every URL relative, so the build works at a domain root
  // (Cloudflare Pages) or under a subpath (e.g. GitHub Pages).
  base: './',
  plugins: process.env.VITEST
    ? []
    : mode === 'demo'
      ? [demoPage] // no offline copy, so visitors always get the latest demo
      : [
        VitePWA({
          registerType: 'autoUpdate',
          includeAssets: ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png'],
          manifest: {
            name: 'Parcel Tracker',
            short_name: 'Parcels',
            description: 'A free, ad-free, private list of your packages.',
            id: './',
            display: 'standalone',
            orientation: 'portrait-primary',
            start_url: './',
            scope: './',
            theme_color: '#2563eb',
            background_color: '#f6f7f9',
            icons: [
              { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
              { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
              { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            ],
          },
          workbox: {
            // Precache the whole app shell so it opens offline.
            globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'],
            navigateFallback: 'index.html',
            // /track belongs to the Worker, never to the offline app shell.
            navigateFallbackDenylist: [/^\/track/],
          },
        }),
      ],
  test: {
    include: ['tests/**/*.test.ts'],
  },
}));
