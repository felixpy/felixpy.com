import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type HtmlTagDescriptor, type Plugin } from 'vite';
import { renderAboutPages } from './scripts/build/about-pages.ts';
import { studioParts } from './scripts/build/studio-parts.ts';
import { assetUrl } from './src/app/asset-url.ts';
import { isMobileDevice } from './src/app/mobile-device.ts';
import { shareImage, siteOrigin } from './src/content/about.ts';
import { partLibraryPath } from './src/scene/blender-parts.ts';
import { zoneBundlePath } from './src/scene/zone-bundles.ts';

const studioFetchPreloads = [
  partLibraryPath('studio'),
  zoneBundlePath('desk') + '.gz',
  zoneBundlePath('north') + '.gz',
  zoneBundlePath('east-workshop') + '.gz',
  zoneBundlePath('south-rear') + '.gz',
  '/media/basis/basis_transcoder.js',
  '/media/basis/basis_transcoder.wasm',
  '/media/lighting/desk-night.pmrem.gz',
  '/media/lighting/desk-day.pmrem.gz',
  '/media/lighting/room-irradiance.gz',
  '/media/lighting/room-visibility.gz',
  '/media/models/room-lod.gz',
  '/media/models/surface-normals.gz',
] as const;

function preloadStudioView(assetBase: string, getManifest: () => Record<string, string>): Plugin {
  return {
    name: 'preload-studio-view',
    transformIndexHtml: {
      order: 'post',
      handler(_, context) {
        if (context.path !== '/index.html') return;
        const manifest = getManifest();
        const tags: HtmlTagDescriptor[] = studioFetchPreloads.map((path) => ({
          tag: 'link',
          attrs: {
            rel: 'preload',
            as: 'fetch',
            crossorigin: '',
            href: assetUrl(path, assetBase, manifest),
          },
        }));
        for (const entry of Object.values(context.bundle ?? {})) {
          if (
            entry.type === 'chunk' &&
            (entry.facadeModuleId?.endsWith('/scene/StudioView.tsx') ||
              entry.name === 'three.core' ||
              entry.fileName.includes('three.core'))
          ) {
            tags.push({
              tag: 'link',
              attrs: {
                rel: 'modulepreload',
                crossorigin: '',
                href: '/' + entry.fileName,
              },
            });
          }
        }
        const preconnectTags: HtmlTagDescriptor[] = [];
        const assetOrigin = assetBase ? new URL(assetBase).origin : '';
        if (assetOrigin) {
          preconnectTags.push(
            {
              tag: 'link',
              attrs: {
                rel: 'preconnect',
                href: assetOrigin,
                crossorigin: '',
              },
              injectTo: 'head-prepend',
            },
            {
              tag: 'link',
              attrs: {
                rel: 'dns-prefetch',
                href: assetOrigin,
              },
              injectTo: 'head-prepend',
            },
          );
        }
        return [
          ...preconnectTags,
          {
            tag: 'template',
            attrs: { id: 'studio-preloads' },
            children: tags,
            injectTo: 'head-prepend',
          },
          {
            tag: 'script',
            children: `if (!(${isMobileDevice.toString()})(navigator)) {
  document.currentScript.before(document.getElementById('studio-preloads').content);
}`,
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const assetBase =
    command === 'build'
      ? (loadEnv(mode, process.cwd(), 'VITE_').VITE_ASSET_BASE_URL?.trim() ?? '')
      : '';
  const parts = studioParts(assetBase);

  return {
    plugins: [
      react(),
      tailwindcss(),
      renderAboutPages(assetBase, parts.getManifest),
      parts.plugin,
      preloadStudioView(assetBase, parts.getManifest),
      {
        name: 'studio-share-image',
        transformIndexHtml(html, { path }) {
          if (path === '/index.html') {
            const manifest = parts.getManifest();
            const resolved = assetBase
              ? assetUrl(shareImage, assetBase, manifest)
              : siteOrigin + assetUrl(shareImage, '', manifest);
            return html.replace(siteOrigin + shareImage, resolved);
          }
        },
      },
    ],
    server: { watch: { ignored: ['**/.review/**', '**/.references/**', '**/.worktrees/**'] } },
    resolve: { tsconfigPaths: true },
    build: {
      copyPublicDir: false,
      rolldownOptions: { input: ['index.html', 'about.html'] },
    },
    experimental: assetBase
      ? {
          renderBuiltUrl(filename) {
            const path = '/' + filename;
            const url = assetUrl(path, assetBase, parts.getManifest());
            if (url !== path) return url;
          },
        }
      : undefined,
  };
});
