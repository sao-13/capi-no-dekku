import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { seoPages } from './scripts/prerender.mjs';

export default defineConfig(({ mode }) => {
  // Only a supabase build ever loads supabase-js, so other builds leave its chunk out of the precache.
  const supabase = loadEnv(mode, '.', 'VITE_').VITE_BACKEND === 'supabase';
  return {
    // The reserved ngrok URL that tunnels to the dev server.
    server: { allowedHosts: ['papaya-anthology-giggly.ngrok-free.dev'] },
    build: {
      rolldownOptions: {
        output: {
          chunkFileNames: (chunk: { moduleIds: string[] }) =>
            chunk.moduleIds.some((id) => id.includes('@supabase')) ? 'assets/supabase-[hash].js' : 'assets/[name]-[hash].js',
        },
      },
    },
    plugins: [
      react(),
      seoPages(),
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
          categories: ['education', 'productivity'],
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
          // The pre-rendered public pages are for first visits and crawlers; offline, index.html serves every route.
          globIgnores: ['**/og.png', 'welcome/**', 'privacy/**', 'terms/**', 'google*.html', '**/og-options/**','**/zen-maru-gothic-[0-9]*', '**/dotgothic16-[0-9]*', ...(supabase ? [] : ['**/supabase-*.js'])],
          runtimeCaching: [
            {
              urlPattern: ({ url, sameOrigin }) =>
                sameOrigin && /\/assets\/(zen-maru-gothic|dotgothic16)-\d+-.*\.woff2$/.test(url.pathname),
              handler: 'CacheFirst',
              options: { cacheName: 'cjk-fonts', expiration: { maxEntries: 400 } },
            },
            {
              // The painted wallpapers (~580 KB together) are cached once chosen, not precached for everyone.
              urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/wallpapers\/[\w-]+\.jpg$/.test(url.pathname),
              handler: 'CacheFirst',
              options: { cacheName: 'wallpapers', expiration: { maxEntries: 20 } },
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
  };
});
