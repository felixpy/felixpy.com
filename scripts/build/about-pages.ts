import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Connect, HtmlTagDescriptor, Plugin } from 'vite';
import AboutPage from '../../src/about/AboutPage.tsx';
import { assetUrl } from '../../src/app/asset-url.ts';
import { aboutPage as page, shareImage, siteOrigin } from '../../src/content/about.ts';
import { profile, publicProfiles } from '../../src/content/profile.ts';

function serveCleanAboutUrls(req: Connect.IncomingMessage, _: unknown, next: Connect.NextFunction) {
  const [pathname, query] = (req.url ?? '').split('?');
  if (pathname === page.path) {
    req.url = `${pathname}.html${query ? `?${query}` : ''}`;
  }
  next();
}

export function renderAboutPages(
  assetBase: string,
  getManifest: () => Record<string, string> = () => ({}),
): Plugin {
  return {
    name: 'render-about-pages',
    configureServer(server) {
      server.middlewares.use(serveCleanAboutUrls);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveCleanAboutUrls);
    },
    transformIndexHtml(html, { path }) {
      if (path !== `${page.path}.html`) return;

      const canonical = siteOrigin + page.path;
      const manifest = getManifest();
      const image = assetBase
        ? assetUrl(shareImage, assetBase, manifest)
        : siteOrigin + assetUrl(shareImage, '', manifest);
      const profileSchema = {
        '@context': 'https://schema.org',
        '@type': 'ProfilePage',
        '@id': `${canonical}#webpage`,
        url: canonical,
        name: page.title,
        description: page.description,
        inLanguage: 'en',
        isPartOf: { '@id': `${siteOrigin}/#website` },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: 'Felix Studio',
              item: `${siteOrigin}/`,
            },
            {
              '@type': 'ListItem',
              position: 2,
              name: 'About',
              item: canonical,
            },
          ],
        },
        mainEntity: {
          '@type': 'Person',
          '@id': `${siteOrigin}/about#felix-yang`,
          name: profile.name,
          alternateName: ['felixpy', 'gofelixpy'],
          jobTitle: 'Senior Software Engineer',
          description: page.description,
          url: canonical,
          mainEntityOfPage: canonical,
          alumniOf: {
            '@type': 'CollegeOrUniversity',
            name: 'Beihang University',
          },
          knowsAbout: [
            'Full-Stack Engineering',
            'Artificial Intelligence',
            'React',
            'Three.js',
            'WebGL',
            'Streaming Video',
            'Short-Form Video',
          ],
          sameAs: [
            publicProfiles.githubProfile,
            publicProfiles.x,
            publicProfiles.instagram,
            publicProfiles.facebook,
          ],
        },
      };
      const tags: HtmlTagDescriptor[] = [
        { tag: 'title', children: page.title },
        { tag: 'meta', attrs: { name: 'description', content: page.description } },
        {
          tag: 'meta',
          attrs: { name: 'robots', content: 'index, follow, max-image-preview:large' },
        },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#060b0f' } },
        { tag: 'link', attrs: { rel: 'canonical', href: canonical } },
        ...Object.entries({
          'og:type': 'profile',
          'og:site_name': 'Felix Studio',
          'og:title': page.title,
          'og:description': page.description,
          'og:url': canonical,
          'og:locale': 'en_US',
          'og:image': image,
          'og:image:alt': page.imageAlt,
          'profile:first_name': 'Felix',
          'profile:last_name': 'Yang',
          'profile:username': 'felixpy',
        }).map(([property, content]) => ({ tag: 'meta', attrs: { property, content } })),
        { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
        { tag: 'meta', attrs: { name: 'twitter:creator', content: '@gofelixpy' } },
        { tag: 'meta', attrs: { name: 'twitter:title', content: page.title } },
        { tag: 'meta', attrs: { name: 'twitter:description', content: page.description } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: image } },
        { tag: 'meta', attrs: { name: 'twitter:image:alt', content: page.imageAlt } },
        {
          tag: 'script',
          attrs: { type: 'application/ld+json' },
          children: JSON.stringify(profileSchema).replace(/</g, '\\u003c'),
        },
      ];

      return {
        html: html.replace('<!-- about content -->', () =>
          renderToStaticMarkup(createElement(AboutPage)),
        ),
        tags: tags.map((tag) => ({ ...tag, injectTo: 'head' })),
      };
    },
  };
}
