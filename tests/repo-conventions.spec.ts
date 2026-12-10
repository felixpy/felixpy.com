import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { initialEnvironment } from '../src/app/environment';

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

test('source and media filenames follow PascalCase components, useName hooks, and kebab-case utilities/media', () => {
  const tsxEntryAllowlist = new Set([
    'src/main.tsx',
    'src/about/main.tsx',
    'src/about/light-field.tsx',
  ]);
  const ignoredSrcFiles = new Set([
    'src/desktop/react-bits/LICENSE.md',
    'src/desktop/react-bits/Aurora.css',
  ]);
  const violations: string[] = [];

  for (const file of walkFiles('src')) {
    const rel = relative(process.cwd(), file).replaceAll('\\', '/');
    if (ignoredSrcFiles.has(rel)) continue;
    const name = basename(file);
    const ext = extname(file);
    const stem = name.slice(0, -ext.length);

    if (ext === '.tsx') {
      if (!tsxEntryAllowlist.has(rel) && !/^[A-Z][A-Za-z0-9]*$/.test(stem)) {
        violations.push(`${rel} (React component .tsx must be PascalCase)`);
      }
    } else if (/^use[A-Z]/.test(stem)) {
      if (!/^use[A-Z][A-Za-z0-9]*$/.test(stem) || ext !== '.ts') {
        violations.push(`${rel} (React hook must use camelCase useName.ts)`);
      }
    } else if (['.ts', '.mts', '.mjs', '.glsl', '.css', '.json'].includes(ext)) {
      if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(stem)) {
        violations.push(
          `${rel} (utility, shader, style, and data filenames must be lowercase kebab-case)`,
        );
      }
    }
  }

  for (const file of walkFiles('public/media')) {
    const rel = relative(process.cwd(), file).replaceAll('\\', '/');
    const name = basename(file);
    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(name)) {
      violations.push(`${rel} (public/media filenames must be lowercase kebab-case)`);
    }
  }

  expect(violations).toEqual([]);
});

test('README.md and README.zh-CN.md stay structurally in sync', () => {
  const en = readFileSync('README.md', 'utf8');
  const zh = readFileSync('README.zh-CN.md', 'utf8');

  const h2Count = (doc: string) => (doc.match(/^## /gm) ?? []).length;
  const images = (doc: string) =>
    [...doc.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]).sort();
  const localLinks = (doc: string) =>
    [...doc.matchAll(/(?<!!)\[[^\]]*\]\(([^)]+)\)/g)]
      .map((m) => m[1])
      .filter(
        (href) =>
          !/^https?:\/\//.test(href) &&
          !href.startsWith('#') &&
          !/^README(\.zh-CN)?\.md$/.test(href),
      )
      .sort();

  expect(h2Count(zh)).toBe(h2Count(en));
  expect(images(zh)).toEqual(images(en));
  expect(localLinks(zh)).toEqual(localLinks(en));
});

test('all relative local file links in tracked repository markdown docs resolve on disk', () => {
  const markdownFiles = [
    'AGENTS.md',
    'README.md',
    'README.zh-CN.md',
    'CONTRIBUTING.md',
    'CODE_OF_CONDUCT.md',
    ...walkFiles('docs').filter((file) => file.endsWith('.md')),
  ].filter((file) => existsSync(file));

  const broken: string[] = [];

  for (const mdFile of markdownFiles) {
    const content = readFileSync(mdFile, 'utf8');
    const dir = dirname(resolve(mdFile));
    for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const rawTarget = match[1].replace(/^<|>$/g, '');
      if (/^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
      const targetPath = rawTarget.split('#')[0];
      if (!targetPath) continue;
      const resolved = resolve(dir, targetPath);
      if (!existsSync(resolved)) {
        broken.push(`${relative(process.cwd(), mdFile)} -> ${rawTarget}`);
      }
    }
  }

  expect(broken).toEqual([]);
});

test('package-lock.json only references the public npm registry', () => {
  const lockfile = readFileSync('package-lock.json', 'utf8');
  const privateUrls = [...lockfile.matchAll(/"resolved":\s*"([^"]+)"/g)]
    .map((m) => m[1])
    .filter((url) => !url.startsWith('https://registry.npmjs.org/'));
  expect(privateUrls).toEqual([]);
});

test('initial locale defaults to English and felix-studio-v1 storage stays backwards compatible', async ({
  page,
}) => {
  expect(initialEnvironment.locale).toBe('en');

  await page.goto('/robots.txt');
  const results = await page.evaluate(async () => {
    const { loadEnvironment } =
      (await import('/src/app/environment-preferences.ts')) as typeof import('../src/app/environment-preferences');

    const cases: Array<{ name: string; raw: string | null }> = [
      { name: 'empty', raw: null },
      { name: 'legacy-night', raw: JSON.stringify({ night: true, city: '纽约', weather: '雨' }) },
      {
        name: 'legacy-day',
        raw: JSON.stringify({ night: false, locale: 'zh', quality: 'low', roomLook: 'warm-film' }),
      },
      {
        name: 'invalid-look',
        raw: JSON.stringify({ roomLook: 'nonexistent', unknownLegacyFlag: 42 }),
      },
      { name: 'corrupt-json', raw: '{broken' },
    ];

    return cases.map(({ name, raw }) => {
      if (raw === null) localStorage.removeItem('felix-studio-v1');
      else localStorage.setItem('felix-studio-v1', raw);
      const env = loadEnvironment('high');
      return {
        name,
        locale: env.locale,
        city: env.city,
        quality: env.quality,
        roomLook: env.roomLook,
        hasTimeOfDay: typeof env.timeOfDay === 'string',
        nightMatchesPhase: (env.timeOfDay === 'night') === env.night,
      };
    });
  });

  const byName = Object.fromEntries(results.map((r) => [r.name, r]));
  expect(byName.empty.locale).toBe('en');
  expect(byName['legacy-night'].city).toBe('纽约');
  expect(byName['legacy-day'].locale).toBe('zh');
  expect(byName['legacy-day'].quality).toBe('low');
  expect(byName['legacy-day'].roomLook).toBe('warm-film');
  expect(byName['invalid-look'].roomLook).toBe(initialEnvironment.roomLook);
  expect(byName['corrupt-json'].locale).toBe('en');
  for (const r of results) {
    expect(r.hasTimeOfDay).toBe(true);
    expect(r.nightMatchesPhase).toBe(true);
  }
});
