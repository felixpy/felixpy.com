import { expect, test, type Page } from '@playwright/test';
import type { Scene, SpotLight, WebGLRenderer } from 'three';

async function start(page: Page) {
  await page.goto('/?review', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__studioReview));
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
  await expect(page.locator('.studio-loading')).toHaveCount(0, { timeout: 20_000 });
}

test('the PC tower exposes a 12-triangle pick proxy and skips spinning fans during picking', async ({
  page,
}) => {
  await page.route('**/zone-desk.glb.gz', (route) => route.abort());
  await page.goto('/media/credits.txt');
  const result = await page.evaluate(async () => {
    const scenePath = '/src/scene/';
    const threePath = '/node_modules/three/build/three.module.js';
    const [T, { tower }, { materials }, { loadParts }, { roomPicking }] = await Promise.all([
      import(threePath),
      import(scenePath + 'hardware.ts'),
      import(scenePath + 'materials.ts'),
      import(scenePath + 'blender-library.ts'),
      import(scenePath + 'room-picking.ts'),
    ]);
    await loadParts('studio');
    const manager = new T.LoadingManager();
    manager.setURLModifier((url: string) =>
      url.replace(/(strix-z890-a|xpg-d50-fubuki)\.glb\.gz$/, '$1.glb'),
    );
    const loaded = new Promise<void>((resolve) => {
      manager.onLoad = resolve;
    });
    const root = new T.Group();
    const aura = Array.from({ length: 7 }, () => new T.MeshStandardMaterial());
    const pc = tower(root, materials(new T.TextureLoader(manager)), aura, manager);
    await loaded;

    const proxy = pc.unit.userData.studioPickProxy as import('three').Mesh | undefined;
    const fans: import('three').Object3D[] = [];
    let interiorRaycasts = 0;
    const nativeRaycast = T.Mesh.prototype.raycast;
    pc.unit.traverse((node: import('three').Object3D) => {
      if (node.name === 'Fan rotor') fans.push(node);
      if (node instanceof T.Mesh && node !== proxy) {
        node.raycast = function (
          this: import('three').Mesh,
          ...args: Parameters<typeof nativeRaycast>
        ) {
          interiorRaycasts++;
          return nativeRaycast.apply(this, args);
        };
      }
    });

    const picker = roomPicking([root]);
    const origin = pc.unit.position.clone().add(new T.Vector3(-1.2, 0, 0.8));
    const direction = pc.unit.position.clone().sub(origin).normalize();
    const ray = new T.Raycaster(origin, direction);
    let hitsProxy = true;
    for (let i = 0; i < 10; i++) {
      for (const fan of fans) fan.rotation.z += 0.25;
      root.updateMatrixWorld(true);
      if (picker.closest(ray) !== proxy) hitsProxy = false;
    }
    picker.dispose();

    const index = proxy?.geometry.index;
    const triangles = index
      ? index.count / 3
      : (proxy?.geometry.attributes.position.count ?? 0) / 3;
    return {
      hasProxy: Boolean(proxy && proxy.parent === pc.unit),
      proxyMaterialVisible: proxy ? (proxy.material as import('three').Material).visible : null,
      triangles,
      fanCount: fans.length,
      hitsProxy,
      interiorRaycasts,
    };
  });

  expect(result).toEqual({
    hasProxy: true,
    proxyMaterialVisible: false,
    triangles: 12,
    fanCount: 11,
    hitsProxy: true,
    interiorRaycasts: 0,
  });
});

test('the Chinese room links describe both projects and open Tailfin source in a new tab @webgl', async ({
  page,
  context,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'felix-studio-v1',
      JSON.stringify({ locale: 'zh', reducedMotion: true, quality: 'low' }),
    ),
  );
  const source = 'https://github.com/felixpy/tailfin';
  await context.route(source, (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await start(page);
  await page.getByRole('button', { name: '打开个人空间面板' }).click();
  const nav = page.getByRole('navigation', { name: '站点导航' });
  await expect(nav.getByRole('link', { name: 'Vitrine 交互式 3D 画廊' })).toHaveAttribute(
    'href',
    '/vitrine',
  );
  const opened = page.waitForEvent('popup');
  await nav.getByRole('link', { name: 'Tailfin 开源飞行模拟器' }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(source);
  await tab.close();
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'room');
});

test('idle desktop pre-warming shades Profile offscreen and reuses its canvas on first open @webgl', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'felix-studio-v1',
      JSON.stringify({ quality: 'low', automaticQuality: false }),
    ),
  );
  await start(page);

  await expect(page.locator('.screen-anchor')).toHaveAttribute('data-visible', 'false');
  await expect(page.locator('.desktop-session')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('.desktop .os-window')).toHaveCount(0);
  await expect(page.locator('.desktop .spectral-shader[data-ready="true"]')).toHaveCount(1, {
    timeout: 15_000,
  });

  await page.evaluate(() => {
    const shader = document.querySelector('.desktop .spectral-shader');
    (window as unknown as { __warmShader?: Element | null }).__warmShader = shader;
  });

  await page.keyboard.press('e');
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'computer');
  await expect(page.locator('.screen-anchor')).toHaveAttribute('data-interactive', 'true', {
    timeout: 20_000,
  });
  await expect(page.getByRole('region', { name: 'About window' })).toBeVisible();

  const reusedCanvas = await page.evaluate(() => {
    const current = document.querySelector('.desktop .spectral-shader');
    return Boolean(
      current && current === (window as unknown as { __warmShader?: Element | null }).__warmShader,
    );
  });
  expect(reusedCanvas).toBe(true);
});

test('pegboard tool shadows stay enabled while returning a workbench item @webgl', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'felix-studio-v1',
      JSON.stringify({
        quality: 'low',
        automaticQuality: false,
        reducedMotion: false,
        toolBoardLamp: true,
      }),
    );
    const scenes: Scene[] = [];
    const renderers: WebGLRenderer[] = [];
    let shadowUpdateCount = 0;
    const events = new EventTarget();
    events.addEventListener('observe', (event) => {
      const detail = (event as CustomEvent<Scene | WebGLRenderer>).detail;
      if ('isScene' in detail && detail.isScene) scenes.push(detail);
      if ('shadowMap' in detail && detail.shadowMap && !renderers.includes(detail)) {
        renderers.push(detail);
        const shadowMap = detail.shadowMap;
        let current = shadowMap.needsUpdate;
        Object.defineProperty(shadowMap, 'needsUpdate', {
          configurable: true,
          get() {
            return current;
          },
          set(value: boolean) {
            if (value) shadowUpdateCount++;
            current = value;
          },
        });
      }
    });
    Object.assign(window, {
      __THREE_DEVTOOLS__: events,
      readBoardWashShadow() {
        for (const scene of scenes) {
          const wash = scene.getObjectByName('Mondrian tool board wash') as SpotLight | undefined;
          if (wash) {
            const shadowMapEnabled = renderers.some((r) => r.shadowMap.enabled);
            return {
              intensity: wash.intensity,
              shadowIntensity: wash.shadow.intensity,
              hasMap: wash.shadow.map !== null,
              shadowMapEnabled,
              shadowUpdateCount,
            };
          }
        }
        return null;
      },
    });
  });

  await start(page);
  const readShadow = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          readBoardWashShadow: () => {
            intensity: number;
            shadowIntensity: number;
            hasMap: boolean;
            shadowMapEnabled: boolean;
            shadowUpdateCount: number;
          } | null;
        }
      ).readBoardWashShadow(),
    );
  const room = page.locator('.studio');
  await expect
    .poll(
      async () => {
        const state = await readShadow();
        return Boolean(
          state &&
          state.intensity > 0 &&
          state.shadowIntensity === 0.8 &&
          state.shadowUpdateCount > 0 &&
          (!state.shadowMapEnabled || state.hasMap),
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const beforeBench = (await readShadow())!;

  await page.evaluate(() => window.__studioReview!.activate('workbench'));
  await expect(room).toHaveAttribute('data-mode', 'bench', { timeout: 20_000 });
  await expect
    .poll(
      async () => {
        const state = await readShadow();
        return Boolean(
          state &&
          state.intensity > 0 &&
          state.shadowIntensity === 0.8 &&
          state.shadowUpdateCount > beforeBench.shadowUpdateCount &&
          (!state.shadowMapEnabled || state.hasMap),
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);

  await page.evaluate(() => window.__studioReview!.activate('multimeter'));
  await expect(room).toHaveAttribute('data-mode', 'inspect');

  const samplesPromise = page.evaluate(
    () =>
      new Promise<{ returningFrames: number; minReturningShadow: number }>((resolve) => {
        const read = (
          window as unknown as {
            readBoardWashShadow: () => { shadowIntensity: number } | null;
          }
        ).readBoardWashShadow;
        let returningFrames = 0;
        let minReturningShadow = Infinity;
        const startAt = performance.now();
        function sample() {
          const mode = document.querySelector('.studio')?.getAttribute('data-mode');
          if (mode === 'returning') {
            returningFrames++;
            const intensity = read()?.shadowIntensity ?? 0;
            if (intensity < minReturningShadow) minReturningShadow = intensity;
          }
          if ((mode === 'bench' && returningFrames > 0) || performance.now() - startAt > 15_000) {
            resolve({ returningFrames, minReturningShadow });
            return;
          }
          requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      }),
  );

  await page.keyboard.press('Escape');
  const samples = await samplesPromise;
  await expect(room).toHaveAttribute('data-mode', 'bench', { timeout: 20_000 });
  expect(samples.returningFrames).toBeGreaterThan(0);
  expect(samples.minReturningShadow).toBe(0.8);

  await page.evaluate(() => window.__studioReview!.activate('tool-board-lamp'));
  await expect
    .poll(
      async () => {
        const state = await readShadow();
        return Boolean(state && state.intensity === 0 && state.shadowIntensity === 0);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const beforeToggleOn = (await readShadow())!;
  await page.evaluate(() => window.__studioReview!.activate('tool-board-lamp'));
  await expect
    .poll(
      async () => {
        const state = await readShadow();
        return Boolean(
          state &&
          state.intensity > 0 &&
          state.shadowIntensity === 0.8 &&
          state.shadowUpdateCount > beforeToggleOn.shadowUpdateCount &&
          (!state.shadowMapEnabled || state.hasMap),
        );
      },
      { timeout: 20_000 },
    )
    .toBe(true);
});
