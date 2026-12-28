import { devices, expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { Quaternion, Vector3 } from 'three';
import { resolveEffectiveFov, roomCameraBounds, roomFov } from '../src/scene/camera';

const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };
const DESKTOP_CHUNK_PATTERN = /\/src\/desktop\/Desktop\.tsx|\/assets\/Desktop-[^/]+\.js/;

function trackDesktopChunks(page: Page) {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (DESKTOP_CHUNK_PATTERN.test(request.url())) requests.push(request.url());
  });
  return requests;
}

function cameraHeading(rotation: [number, number, number, number]) {
  return new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...rotation)).normalize();
}

function expectInsideRoom(position: [number, number, number]) {
  for (const coord of position) expect(Number.isFinite(coord)).toBe(true);
  expect(position[0]).toBeGreaterThanOrEqual(roomCameraBounds.minX - 1e-3);
  expect(position[0]).toBeLessThanOrEqual(roomCameraBounds.maxX + 1e-3);
  expect(position[1]).toBeGreaterThanOrEqual(roomCameraBounds.minY - 1e-3);
  expect(position[1]).toBeLessThanOrEqual(roomCameraBounds.maxY + 1e-3);
  expect(position[2]).toBeGreaterThanOrEqual(roomCameraBounds.minZ - 1e-3);
  expect(position[2]).toBeLessThanOrEqual(roomCameraBounds.maxZ + 1e-3);
}

async function startMobileStudio(
  page: Page,
  options?: {
    reducedMotion?: boolean;
    instrumentWebGl?: boolean;
    emulateMobileUa?: boolean;
    url?: string;
  },
) {
  const {
    reducedMotion = true,
    instrumentWebGl = false,
    emulateMobileUa = true,
    url = '/?review&studio-platform=mobile',
  } = options ?? {};
  await page.setViewportSize(PORTRAIT);
  await page.route('https://api.open-meteo.com/**', (route) => route.abort());
  await page.addInitScript(
    ({ userAgent, reducedMotion, instrumentWebGl, emulateMobileUa }) => {
      if (emulateMobileUa) {
        Object.defineProperty(navigator, 'userAgent', { value: userAgent });
        Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
      }
      if (!localStorage.getItem('felix-studio-v1')) {
        localStorage.setItem('felix-studio-v1', JSON.stringify({ reducedMotion }));
      }
      if (instrumentWebGl) {
        const counter = { draws: 0 };
        (window as unknown as { __mobileGlStats?: { draws: number } }).__mobileGlStats = counter;
        const origDrawElements = WebGL2RenderingContext.prototype.drawElements;
        WebGL2RenderingContext.prototype.drawElements = function (...args) {
          counter.draws++;
          return origDrawElements.apply(this, args);
        };
        const origDrawArrays = WebGL2RenderingContext.prototype.drawArrays;
        WebGL2RenderingContext.prototype.drawArrays = function (...args) {
          counter.draws++;
          return origDrawArrays.apply(this, args);
        };
      }
    },
    {
      userAgent: devices['iPhone 13'].userAgent,
      reducedMotion,
      instrumentWebGl,
      emulateMobileUa,
    },
  );
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      Boolean(window.__studioReview) &&
      performance.getEntriesByName('studio-room-shaded').length > 0 &&
      !document.querySelector('.studio-loading'),
    null,
    { timeout: 120_000 },
  );
  await expect(page.locator('.studio')).toHaveAttribute('data-platform', 'mobile');
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
}

test('mobile falls back to the 2D profile when WebGL2 is unavailable without loading Desktop', async ({
  page,
}) => {
  const desktopRequests = trackDesktopChunks(page);
  await page.setViewportSize(PORTRAIT);
  await page.addInitScript((userAgent) => {
    Object.defineProperty(navigator, 'userAgent', { value: userAgent });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      options?: unknown,
    ) {
      if (type === 'webgl2') return null;
      return orig.call(this, type as '2d', options as CanvasRenderingContext2DSettings);
    } as typeof orig;
  }, devices['iPhone 13'].userAgent);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('.mobile-home')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Taste Is All\s*You Need/ })).toBeVisible();
  await expect(page.locator('.desktop, .studio-canvas, .screen-anchor')).toHaveCount(0);
  expect(desktopRequests).toEqual([]);
});

test('mobile enters 3D Studio directly, skips Desktop chunk, and preserves heading across portrait-to-landscape resize @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desktopRequests = trackDesktopChunks(page);
  await startMobileStudio(page);

  await expect(page.locator('.mobile-home')).toHaveCount(0);
  await expect(page.locator('.screen-anchor')).toHaveCount(0);
  await expect(page.locator('.world-cue')).toHaveCount(0);
  await expect(page.locator('.studio-canvas canvas')).toBeVisible();
  await expect(page.locator('.studio-canvas')).toHaveCSS('filter', 'none');

  const screenshotDir = process.env.MOBILE_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({
      path: join(screenshotDir, 'mobile-studio-portrait.png'),
      fullPage: false,
    });
  }

  // Turn the camera in portrait so heading is non-zero before rotating to landscape.
  await page.mouse.move(280, 420);
  await page.mouse.down();
  await page.mouse.move(140, 390, { steps: 10 });
  await page.mouse.up();

  await expect
    .poll(async () => {
      const snap = await page.evaluate(() => window.__studioReview!.camera());
      return Math.abs(cameraHeading(snap.rotation).x);
    })
    .toBeGreaterThan(0.15);

  const portraitPose = await page.evaluate(() => window.__studioReview!.camera());
  const expectedPortraitFov = resolveEffectiveFov(roomFov, PORTRAIT.width / PORTRAIT.height, true);
  expect(portraitPose.fov).toBeGreaterThan(roomFov + 5);
  expect(portraitPose.fov).toBeCloseTo(expectedPortraitFov, 1);
  expectInsideRoom(portraitPose.position);
  for (const q of portraitPose.rotation) expect(Number.isFinite(q)).toBe(true);

  const portraitHeading = cameraHeading(portraitPose.rotation);

  // Rotate viewport to landscape (844x390) and verify heading + FOV + room bounds.
  await page.setViewportSize(LANDSCAPE);
  await expect
    .poll(async () => (await page.evaluate(() => window.__studioReview!.camera())).fov)
    .toBeCloseTo(roomFov, 1);

  const landscapePose = await page.evaluate(() => window.__studioReview!.camera());
  expect(landscapePose.fov).toBeLessThan(portraitPose.fov);
  expectInsideRoom(landscapePose.position);
  for (const q of landscapePose.rotation) expect(Number.isFinite(q)).toBe(true);
  const landscapeHeading = cameraHeading(landscapePose.rotation);
  expect(portraitHeading.angleTo(landscapeHeading)).toBeLessThan(0.03);

  if (screenshotDir) {
    // Re-center heading for a clean landscape screenshot of the studio room.
    await page.setViewportSize(LANDSCAPE);
    await page.goto('/?review&studio-platform=mobile', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () =>
        Boolean(window.__studioReview) &&
        performance.getEntriesByName('studio-room-shaded').length > 0 &&
        !document.querySelector('.studio-loading'),
      null,
      { timeout: 120_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({
      path: join(screenshotDir, 'mobile-studio-landscape.png'),
      fullPage: false,
    });
  }

  expect(desktopRequests).toEqual([]);
});

async function swipeRight(page: Page, startX = 40, y = 420, distance = 220) {
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(startX + distance, y + 6, { steps: 8 });
  await page.mouse.up();
}

async function openComputerOverlay(page: Page) {
  const point = await page.evaluate(() => window.__studioReview!.project('computer'));
  expect(point).not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'computer');
  const overlay = page.locator('[data-mobile-profile-overlay]');
  await expect(overlay).toBeVisible();
  return overlay;
}

test('browser back (popstate) from the mobile profile returns to the 3D studio and resumes rendering @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await startMobileStudio(page, { instrumentWebGl: true });
  const marker = await page.evaluate(() => {
    (window as unknown as { __sameDocument: string }).__sameDocument = 'alive';
    return history.length;
  });
  const overlay = await openComputerOverlay(page);
  expect(await page.evaluate(() => history.length)).toBe(marker + 1);

  await page.waitForTimeout(300);
  const paused = await page.evaluate(
    () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
  );
  await page.waitForTimeout(300);
  expect(
    await page.evaluate(
      () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
    ),
  ).toBe(paused);

  await page.evaluate(() => history.back());
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
        ),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(paused);

  // The back gesture stayed inside the site: same document, studio still mounted, no stale entry.
  expect(
    await page.evaluate(() => (window as unknown as { __sameDocument?: string }).__sameDocument),
  ).toBe('alive');
  expect(page.url()).toContain('studio-platform=mobile');
  expect(await page.evaluate(() => history.state?.studioOverlay)).toBeUndefined();

  // Reopening works again after a popstate dismissal, and Escape also closes it without leaks.
  const reopened = await openComputerOverlay(page);
  await page.keyboard.press('Escape');
  await expect(reopened).toHaveCount(0);
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
  await expect.poll(() => page.evaluate(() => history.state?.studioOverlay)).toBeUndefined();
  expect(
    await page.evaluate(() => (window as unknown as { __sameDocument?: string }).__sameDocument),
  ).toBe('alive');
});

test('a touch swipe-right on the mobile profile follows the finger and returns to the 3D studio @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await startMobileStudio(page, { reducedMotion: false });
  const overlay = await openComputerOverlay(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y = 420) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: x!, y }],
    });
  await touch('touchStart', 40);
  await page.waitForTimeout(80);
  await touch('touchMove', 70);
  await page.waitForTimeout(120);
  await touch('touchMove', 110);
  await page.waitForTimeout(120);
  await expect(overlay).toHaveAttribute('data-swiping', 'true');
  const offset = await overlay.evaluate((node) => new DOMMatrixReadOnly(node.style.transform).m41);
  expect(offset).toBeGreaterThan(40);
  await touch('touchMove', 280);
  await touch('touchEnd');
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
  await expect.poll(() => page.evaluate(() => history.state?.studioOverlay)).toBeUndefined();
});

test('clicking the computer on mobile opens MobileProfileOverlay, pauses 3D rendering, and returns by swiping right @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desktopRequests = trackDesktopChunks(page);
  await startMobileStudio(page, { instrumentWebGl: true });

  const point = await page.evaluate(() => window.__studioReview!.project('computer'));
  expect(point).not.toBeNull();
  await page.mouse.click(point!.x, point!.y);

  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'computer');
  const overlay = page.locator('[data-mobile-profile-overlay]');
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveAttribute('role', 'dialog');
  await expect(overlay.getByRole('heading', { name: /Taste Is All\s*You Need/ })).toBeVisible();

  // No on-screen Back button or FPS meter: the profile header is completely clean.
  await expect(page.getByRole('button', { name: /Back to Studio|返回工作室/ })).toHaveCount(0);
  await expect(page.locator('.mobile-profile-back, .mobile-profile-overlay-bar')).toHaveCount(0);
  await expect(page.locator('.fps-meter')).toHaveCount(0);
  expect(await page.evaluate(() => history.state?.studioOverlay)).toBe('mobile-profile');

  const screenshotDir = process.env.MOBILE_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({
      path: join(screenshotDir, 'mobile-profile-overlay.png'),
      fullPage: false,
    });
  }

  // Wait one settle frame, then verify WebGL draws stay strictly paused while overlay is open.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const drawsBeforePauseWait = await page.evaluate(
    () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
  );
  await page.waitForTimeout(450);
  const drawsAfterPauseWait = await page.evaluate(
    () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
  );
  expect(drawsAfterPauseWait).toBe(drawsBeforePauseWait);

  // Vertical scrolling of the profile must not dismiss the overlay.
  await page.mouse.move(200, 500);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => overlay.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await page.mouse.move(200, 600);
  await page.mouse.down();
  await page.mouse.move(206, 420, { steps: 6 });
  await page.mouse.up();
  await expect(overlay).toBeVisible();

  // A short, slow swipe-right springs back instead of dismissing.
  await page.mouse.move(60, 400);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.move(80, 402);
  await page.waitForTimeout(150);
  await page.mouse.move(100, 402);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect(overlay).toBeVisible();
  await expect(overlay).not.toHaveAttribute('data-swiping');
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'computer');

  // Swipe right past the threshold returns cleanly to the 3D studio and resumes rendering.
  const historyBefore = await page.evaluate(() => history.length);
  await swipeRight(page);
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
  await expect(page.locator('.fps-meter')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => history.state?.studioOverlay)).toBeUndefined();
  expect(page.url()).toContain('studio-platform=mobile');
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __mobileGlStats: { draws: number } }).__mobileGlStats.draws,
        ),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(drawsAfterPauseWait);

  expect(desktopRequests).toEqual([]);
});

test('mobile bench mode exposes a touch exit button and PhoneHome opens as a dismissible sheet @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desktopRequests = trackDesktopChunks(page);
  await startMobileStudio(page);

  const studio = page.locator('.studio');
  await page.evaluate(() => window.__studioReview!.activate('workbench'));
  await expect(studio).toHaveAttribute('data-mode', 'bench');

  const benchExit = page.locator('button.workbench-exit-button');
  await expect(benchExit).toBeVisible();
  await expect(benchExit).toContainText('Return to desk');
  await expect(benchExit.locator('kbd')).toHaveCount(0);
  const benchBox = await benchExit.boundingBox();
  expect(benchBox!.width).toBeGreaterThanOrEqual(44);
  expect(benchBox!.height).toBeGreaterThanOrEqual(44);
  const benchAudioBox = await page.locator('[data-audio-toggle]').boundingBox();
  expect(benchAudioBox).not.toBeNull();
  expect(benchBox!.x + benchBox!.width).toBeLessThan(benchAudioBox!.x);

  await benchExit.click();
  await expect(studio).toHaveAttribute('data-mode', 'room');
  await expect(benchExit).toHaveCount(0);

  // Open PhoneHome on mobile and verify sheet presentation, switch toggling, and close controls.
  await page.evaluate(() => window.__studioReview!.activate('development-phone'));
  await expect(studio).toHaveAttribute('data-mode', 'inspect');

  const sheet = page.locator('[data-phone-home][data-presentation="sheet"]');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('data-visible', 'true');
  await expect(sheet).toHaveAttribute('role', 'dialog');
  await expect(sheet.getByRole('switch')).toHaveCount(8);

  const deskLamp = sheet.getByRole('switch', { name: 'Desk lamp', exact: true });
  const initialChecked = await deskLamp.getAttribute('aria-checked');
  await deskLamp.click();
  await expect(deskLamp).toHaveAttribute(
    'aria-checked',
    initialChecked === 'true' ? 'false' : 'true',
  );

  const closeButton = sheet.locator('.phone-home-close');
  await expect(closeButton).toBeVisible();
  const closeBox = await closeButton.boundingBox();
  expect(closeBox!.width).toBeGreaterThanOrEqual(44);
  expect(closeBox!.height).toBeGreaterThanOrEqual(44);
  await closeButton.click();

  await expect(page.locator('[data-phone-home]')).toHaveCount(0);
  await expect(studio).toHaveAttribute('data-mode', 'room');

  // Re-open PhoneHome and verify backdrop tap dismisses the sheet.
  await page.evaluate(() => window.__studioReview!.activate('development-phone'));
  await expect(sheet).toBeVisible();
  const backdrop = page.locator('[data-phone-home-backdrop]');
  await expect(backdrop).toBeVisible();
  await backdrop.click({ position: { x: 10, y: 10 } });
  await expect(page.locator('[data-phone-home]')).toHaveCount(0);
  await expect(studio).toHaveAttribute('data-mode', 'room');

  expect(desktopRequests).toEqual([]);
});

test('mobile exposes a 44px sound toggle that mutes and unlocks m4a studio music and rain audio without legacy extensions @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const audioRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/media/audio/')) audioRequests.push(request.url());
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'felix-studio-v1',
      JSON.stringify({ reducedMotion: true, weather: '雨', rainAudio: true }),
    );
    const events: Array<{ type: 'play' | 'pause'; src: string; muted: boolean }> = [];
    (window as unknown as { __audioEvents?: typeof events }).__audioEvents = events;
    let unlocked = false;
    window.addEventListener(
      'click',
      () => {
        unlocked = true;
      },
      { capture: true, once: true },
    );
    const origPlay = HTMLMediaElement.prototype.play;
    const origPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = async function () {
      events.push({ type: 'play', src: this.src, muted: this.muted });
      if (!unlocked) throw new DOMException('Audio requires a gesture', 'NotAllowedError');
      return origPlay.call(this).catch(() => {});
    };
    HTMLMediaElement.prototype.pause = function () {
      events.push({ type: 'pause', src: this.src, muted: this.muted });
      return origPause.call(this);
    };
  });
  await startMobileStudio(page);

  const toggle = page.locator('[data-audio-toggle]');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveAttribute('aria-label', 'Mute studio audio');

  const toggleBox = await toggle.boundingBox();
  expect(toggleBox).not.toBeNull();
  expect(toggleBox!.width).toBeGreaterThanOrEqual(44);
  expect(toggleBox!.height).toBeGreaterThanOrEqual(44);
  // Placed cleanly in the bottom-right corner safe area.
  expect(toggleBox!.x + toggleBox!.width).toBeGreaterThanOrEqual(PORTRAIT.width - 32);
  expect(toggleBox!.x + toggleBox!.width).toBeLessThanOrEqual(PORTRAIT.width - 12);
  expect(toggleBox!.y).toBeGreaterThan(PORTRAIT.height / 2);
  expect(toggleBox!.y + toggleBox!.height).toBeLessThanOrEqual(PORTRAIT.height);

  const fpsBox = await page.locator('.fps-meter').boundingBox();
  if (fpsBox) {
    expect(toggleBox!.y).toBeGreaterThanOrEqual(fpsBox.y + fpsBox.height);
  }
  const minimapBox = await page.locator('.studio-minimap').boundingBox();
  if (minimapBox) {
    expect(toggleBox!.y).toBeGreaterThanOrEqual(minimapBox.y + minimapBox.height);
  }

  // First tap mutes studio audio without triggering unmuted playback.
  await page.evaluate(() => {
    const list = (window as unknown as { __audioEvents?: unknown[] }).__audioEvents;
    if (list) list.length = 0;
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveAttribute('aria-label', 'Unmute studio audio');
  const muteEvents = await page.evaluate(
    () =>
      (
        window as unknown as {
          __audioEvents?: Array<{ type: 'play' | 'pause'; src: string; muted: boolean }>;
        }
      ).__audioEvents ?? [],
  );
  expect(muteEvents.filter((entry) => entry.type === 'play')).toEqual([]);

  // Second tap unmutes and synchronously starts both .m4a music and rain audio.
  await page.evaluate(() => {
    const list = (window as unknown as { __audioEvents?: unknown[] }).__audioEvents;
    if (list) list.length = 0;
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveAttribute('aria-label', 'Mute studio audio');

  const events = await page.evaluate(
    () =>
      (
        window as unknown as {
          __audioEvents?: Array<{ type: 'play' | 'pause'; src: string; muted: boolean }>;
        }
      ).__audioEvents ?? [],
  );
  expect(
    events.some(
      (entry) =>
        entry.type === 'play' &&
        entry.src.includes('/media/audio/music/') &&
        entry.src.endsWith('.m4a') &&
        !entry.muted,
    ),
  ).toBe(true);
  expect(
    events.some(
      (entry) =>
        entry.type === 'play' &&
        entry.src.includes('/media/audio/ambience/rain-window') &&
        entry.src.endsWith('.m4a'),
    ),
  ).toBe(true);
  expect(audioRequests.some((url) => /\.(ogg|mp3)(?:$|\?)/i.test(url))).toBe(false);

  // Computer mode keeps the mobile profile overlay completely clean.
  await openComputerOverlay(page);
  await expect(toggle).toHaveCount(0);
  await expect(page.locator('[data-studio-portal-trigger]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeVisible();

  // Bottom-left spatial portal button opens the links popover without overlapping the audio toggle.
  const portalTrigger = page.locator('[data-studio-portal-trigger]');
  await expect(portalTrigger).toBeVisible();
  const portalBox = await portalTrigger.boundingBox();
  expect(portalBox).not.toBeNull();
  expect(portalBox!.x).toBeGreaterThanOrEqual(12);
  expect(portalBox!.x + portalBox!.width).toBeLessThan(toggleBox!.x);
  await portalTrigger.click();
  const portalPanel = page.locator('[data-studio-portal]');
  await expect(portalPanel).toBeVisible();
  await expect(portalPanel.getByRole('link', { name: /About/ })).toHaveAttribute('href', '/about');
  const vitrinePortalLink = portalPanel.getByRole('link', {
    name: 'Vitrine Interactive 3D gallery',
  });
  await expect(vitrinePortalLink).toHaveAttribute('href', '/vitrine');
  await expect(vitrinePortalLink).toHaveAttribute('target', '_blank');
  const tailfinPortalLink = portalPanel.getByRole('link', {
    name: 'Tailfin Open-source flight simulator',
  });
  await expect(tailfinPortalLink).toHaveAttribute('href', 'https://github.com/felixpy/tailfin');
  await expect(tailfinPortalLink).toHaveAttribute('target', '_blank');
  await expect(tailfinPortalLink).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(tailfinPortalLink).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(portalPanel.getByRole('link', { name: 'Facebook' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(portalPanel).toBeHidden();
});

test('webglcontextlost on mobile falls back gracefully to the 2D profile @webgl', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const desktopRequests = trackDesktopChunks(page);
  await startMobileStudio(page);

  const defaultPrevented = await page.evaluate(() => {
    const canvas = document.querySelector('.studio-canvas canvas');
    if (!canvas) throw new Error('Studio canvas missing');
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(defaultPrevented).toBe(true);

  await expect(page.locator('.mobile-home')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Taste Is All\s*You Need/ })).toBeVisible();
  await expect(page.locator('.studio-canvas')).toHaveCount(0);
  expect(desktopRequests).toEqual([]);
});

test.describe('mobile canvas sharpness on a 3x phone', () => {
  test.use({ deviceScaleFactor: 3 });

  for (const gpu of [
    { name: 'Adreno (TM) 750', tier: 'high', dpr: 2, antialias: true },
    { name: 'Mali-G52 MC2', tier: 'balanced', dpr: 1.5, antialias: false },
  ]) {
    test(`${gpu.tier} mobile GPU renders at DPR ${gpu.dpr} with antialias=${gpu.antialias} instead of sticking at 1 @webgl`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await page.addInitScript((renderer) => {
        const getParameter = WebGL2RenderingContext.prototype.getParameter;
        WebGL2RenderingContext.prototype.getParameter = function (parameter: number) {
          // WEBGL_debug_renderer_info.UNMASKED_RENDERER_WEBGL
          if (parameter === 0x9246) return `ANGLE (Qualcomm, ${renderer}, OpenGL ES 3.2)`;
          return getParameter.call(this, parameter);
        };
      }, gpu.name);
      await startMobileStudio(page);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(3);
      const { ratio, antialias } = await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('.studio-canvas canvas')!;
        const attributes = canvas.getContext('webgl2')!.getContextAttributes()!;
        return { ratio: canvas.width / canvas.clientWidth, antialias: attributes.antialias };
      });
      expect(ratio).toBeCloseTo(gpu.dpr, 1);
      expect(antialias).toBe(gpu.antialias);
    });
  }
});
