import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // './' keeps every URL relative, so the build works at a domain root
  // (Cloudflare Pages) or under a subpath (e.g. GitHub Pages).
  base: './',
  plugins: process.env.VITEST
    ? []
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
});
