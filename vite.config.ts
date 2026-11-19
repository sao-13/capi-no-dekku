import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      // Registered from React (components/PwaUpdates.tsx) via virtual:pwa-register/react.
      injectRegister: false,
      devOptions: { enabled: false },
      // The png glob below already precaches the icons; this avoids duplicate entries.
      includeManifestIcons: false,
      manifest: {
        name: 'Capi’s Deck',
        short_name: 'Capi’s Deck',
        description:
          'Capi’s Deck is a quiet place to make flashcards, review them on a schedule, and see how your studying adds up.',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        lang: 'en',
        // Keep in sync with tokens.css: light --sidebar (mobile top bar) and light --bg.
        theme_color: '#e9e5d6',
        background_color: '#f1ecdf',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // mjs: the pdf.js worker used by the Card studio.
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2}'],
        // The numbered CJK font subsets (~4.8 MB) are cached on first use instead (below).
        globIgnores: ['**/og.png', '**/zen-maru-gothic-[0-9]*', '**/dotgothic16-[0-9]*'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && /\/assets\/(zen-maru-gothic|dotgothic16)-\d+-.*\.woff2$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'cjk-fonts', expiration: { maxEntries: 400 } },
          },
        ],
        // Any future /api or auth callback path must go in navigateFallbackDenylist.
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
  ],
});
