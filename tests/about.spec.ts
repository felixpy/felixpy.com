import { expect, test } from '@playwright/test';

test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 844 } });

test('the link index keeps titles and notes clear of the destination URLs', async ({ page }) => {
  await page.goto('/about');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 961, 1201, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const overlaps = await page
      .locator('.about-link-row-left')
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.scrollWidth > label.clientWidth)
          .map((label) => label.textContent),
      );
    expect(overlaps, `Overlapping link labels at ${width}px`).toEqual([]);
  }
});

test('the static English About page exposes biography, real links, and canonical metadata', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const tailfin = 'https://github.com/felixpy/tailfin';
  const fallbackLink = page.getByRole('link', { name: 'Tailfin' });
  await expect(fallbackLink).toHaveAttribute('href', tailfin);
  await expect(fallbackLink).toHaveAttribute('target', '_blank');
  await page.getByRole('link', { name: 'About Felix Yang' }).click();
  await expect(page.getByRole('heading', { name: 'Felix Yang', level: 1 })).toBeVisible();
  await expect(page.getByText('Full-stack engineer building with AI')).toBeVisible();
  await expect(page.getByText('Streaming video', { exact: true })).toBeVisible();
  await expect(page.getByText('Computer Science', { exact: true })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://felixpy.com/about',
  );
  const profile = JSON.parse(await page.locator('script[type="application/ld+json"]').innerHTML());
  expect(profile.isPartOf).toEqual({ '@id': 'https://felixpy.com/#website' });
  expect(profile.mainEntity.alternateName).toEqual(['felixpy', 'gofelixpy']);
  expect(profile.mainEntity.sameAs).toEqual([
    'https://github.com/felixpy',
    'https://x.com/gofelixpy',
    'https://www.instagram.com/gofelixpy/',
    'https://www.facebook.com/felixpy.1993',
  ]);

  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('link[hreflang]')).toHaveCount(0);

  const flagshipLinks = page.locator('.about-flagship');
  await expect(flagshipLinks).toHaveCount(2);
  await expect(flagshipLinks.nth(0)).toHaveAttribute('href', 'https://x.com/gofelixpy');
  await expect(flagshipLinks.nth(1)).toHaveAttribute('href', 'https://github.com/felixpy');

  const nav = page.getByRole('navigation', { name: 'Primary' });
  for (const [name, href] of [
    ['Vitrine', '/vitrine'],
    ['Tailfin', tailfin],
  ]) {
    const link = nav.getByRole('link', { name });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toBeInViewport({ ratio: 1 });
  }

  const additionalLinks = page.locator('.about-link-row');
  await expect(additionalLinks).toHaveCount(5);
  await expect(additionalLinks.nth(0)).toHaveAttribute(
    'href',
    'https://www.instagram.com/gofelixpy/',
  );
  await expect(additionalLinks.nth(1)).toHaveAttribute(
    'href',
    'https://www.facebook.com/felixpy.1993',
  );
  await expect(additionalLinks.nth(2)).toHaveAttribute('href', '/vitrine');
  await expect(additionalLinks.nth(2)).toHaveAttribute('target', '_blank');
  await expect(additionalLinks.nth(3)).toHaveAttribute('href', tailfin);
  await expect(additionalLinks.nth(3)).toHaveAttribute('target', '_blank');
  await expect(additionalLinks.nth(3)).toContainText('github.com/felixpy/tailfin');
  await expect(additionalLinks.nth(4)).toHaveAttribute(
    'href',
    'https://github.com/felixpy/felixpy.com',
  );

  await expect(page.locator('.about-footer-links a')).toHaveCount(4);
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Explore studio' })).toHaveAttribute('href', '/');

  expect(await page.locator('html').evaluate((html) => html.scrollWidth === html.clientWidth)).toBe(
    true,
  );

  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBe(true);
  const urls = await sitemap.text();
  expect(urls).toContain('https://felixpy.com/about');
  expect(urls).toContain('https://felixpy.com/vitrine');
  expect(urls).not.toContain('/zh/about');
  const robots = await request.get('/robots.txt');
  expect(await robots.text()).toContain('Sitemap: https://felixpy.com/sitemap.xml');
  const llms = await request.get('/llms.txt');
  const llmsText = await llms.text();
  expect(llmsText).toContain('https://felixpy.com/about');
  expect(llmsText).toContain('https://felixpy.com/vitrine');
  expect(llmsText).toContain(tailfin);
  expect(llmsText).toContain('https://www.instagram.com/gofelixpy/');
  expect(llmsText).toContain('https://www.facebook.com/felixpy.1993');
});
