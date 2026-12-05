import {
  Camera,
  CanvasTexture,
  DoubleSide,
  Frustum,
  Group,
  InstancedMesh,
  Light,
  Line,
  Material,
  Matrix4,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  UnsignedByteType,
} from 'three';
import type { Object3D, WebGLRenderTarget, WebGLRenderer } from 'three';

type Renderable = Mesh | Line | Points;
type LinkedProgram = NonNullable<WebGLRenderer['info']['programs']>[number] & {
  isReady?: () => boolean;
};
type WarmupPass = { material: Material; target: WebGLRenderTarget };
type WarmupMode = 'paced' | 'adaptive' | 'catch-up' | 'isolated-catch-up';
type LiveFront = {
  submitted: Set<string>;
  context: string;
  linking: boolean;
  revision: number;
  scannedAt: number;
};

const pacedProgramLimit = 2;
const pacedFrameBudget = 3;
const adaptiveProgramLimit = 4;
const steadyInterval = 8.5;
const fallbackInterval = 16.7;
const steadyWindow = 750;
const liveFrontBatchLimit = 4;
const liveFrontScanInterval = 100;
const smallMapBatchBudget = 3;
const smallMapBatchLimit = 3;
const smallMapBatchBytes = 512 * 1024;

function renderable(object: Object3D): object is Renderable {
  return object instanceof Mesh || object instanceof Line || object instanceof Points;
}

function materialVersion(material: Material) {
  return material.id + '/' + material.version;
}

function smallMapBytes(texture: Texture) {
  if (
    (texture.constructor !== Texture && texture.constructor !== CanvasTexture) ||
    !texture.source.dataReady ||
    texture.format !== RGBAFormat ||
    texture.type !== UnsignedByteType ||
    texture.internalFormat !== null ||
    texture.mipmaps.length
  )
    return Infinity;
  const image = texture.image as
    | { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number }
    | undefined;
  let width = image?.naturalWidth ?? image?.width;
  let height = image?.naturalHeight ?? image?.height;
  if (!width || !height || !Number.isSafeInteger(width) || !Number.isSafeInteger(height))
    return Infinity;
  if (width < 1 || height < 1) return Infinity;
  let bytes = width * height * 4;
  if (texture.generateMipmaps && bytes <= smallMapBatchBytes) {
    while (width > 1 || height > 1) {
      width = Math.max(1, Math.floor(width / 2));
      height = Math.max(1, Math.floor(height / 2));
      bytes += width * height * 4;
    }
  }
  return bytes;
}

export function roomWarmup(
  gl: WebGLRenderer,
  scene: Scene,
  camera: Camera,
  passes: WarmupPass[] = [],
  mode?: WarmupMode,
  subtrees?: readonly Object3D[],
  keepPreviewPrograms = false,
  skipResidentMaps = false,
) {
  const isolated = mode === 'isolated-catch-up';
  const options =
    isolated && typeof location !== 'undefined' ? new URLSearchParams(location.search) : undefined;
  const pruneResidentMaps =
    isolated && (skipResidentMaps || options?.get('studio-warmup-maps') === 'resident');
  const batchSmallMaps = options?.get('studio-warmup-small-maps') === 'on';
  const catchUp = mode === 'catch-up' || isolated;
  const pacePrograms = mode === 'paced' || mode === 'adaptive';
  const batchLimit = subtrees ? 6 : 20;
  let seen = new WeakMap<Renderable, string>();
  const materials = new WeakMap<Material, Texture[]>();
  const maps = new Set<Texture>();
  const frontMaps = new Set<Texture>();
  const queue: Renderable[] = [];
  const frontQueue: Renderable[] = [];
  const group = new Group();
  let offset = 0;
  const view = new Frustum();
  const projection = new Matrix4();
  const trackedMaterials = new WeakMap<Material, { version: number; revision: number }>();
  const knownPrograms = new WeakSet<LinkedProgram>(
    pacePrograms || catchUp ? (gl.info.programs ?? []) : [],
  );
  const programs = new Set<LinkedProgram>();
  let partial = new WeakMap<Renderable, { version: string; nextMaterial: number }>();
  let visible: Renderable[] = [];
  let visibleOffset = 0;
  let visibleAt = Number.NEGATIVE_INFINITY;
  let detailRevision = -1;
  let environment = scene.environment;
  let lights = '';
  let surface: WebGLRenderTarget | null = null;
  let nextPass = 0;
  let programLimit = pacedProgramLimit;
  let lastSubmission: number | undefined;
  let steadyFor = 0;
  let disposed = false;
  let warmingSubtrees = false;
  let liveFront: LiveFront | undefined;
  let smallMapBatches = 0;
  let bgLinking = false;
  let totalUploadMaps = 0;
  let totalFrontMaps = 0;
  const bgSignatures = new Set<string>();
  const inflightCompileAll = new Set<Promise<unknown>>();

  function traverseWarmable(object: Object3D, callback: (node: Object3D) => void) {
    if (
      !object.visible &&
      object.userData.studioZoneCulled !== true &&
      object.userData.studioZoneGated !== true &&
      object.userData.studioWarmable !== true
    )
      return;
    callback(object);
    for (let i = 0; i < object.children.length; i++) {
      traverseWarmable(object.children[i], callback);
    }
  }

  function hasPreviewProgram(object: Renderable, target: WebGLRenderTarget | null) {
    const { material } = object;
    if (
      !keepPreviewPrograms ||
      target !== null ||
      object.userData.studioKeepPreviewProgram !== true ||
      !(material instanceof ShaderMaterial) ||
      material.lights ||
      !gl.properties.has(material)
    )
      return false;
    const state = gl.properties.get(material) as {
      currentProgram?: LinkedProgram;
      uniformsList?: unknown;
      __version?: number;
      outputColorSpace?: string;
      toneMapping?: number;
    };
    return (
      !!state.currentProgram?.program &&
      state.uniformsList != null &&
      state.__version === material.version &&
      state.outputColorSpace === gl.outputColorSpace &&
      state.toneMapping === (material.toneMapped ? gl.toneMapping : NoToneMapping)
    );
  }

  function warmupBatch(batch: Renderable[], target: WebGLRenderTarget | null) {
    return keepPreviewPrograms && target === null
      ? batch.filter((object) => !hasPreviewProgram(object, target))
      : batch;
  }

  function budgetAfterDraw() {
    const now = performance.now();
    if (mode === 'adaptive') {
      const interval = lastSubmission === undefined ? 0 : now - lastSubmission;
      lastSubmission = now;
      const previous = programLimit;
      if (interval >= fallbackInterval) programLimit = pacedProgramLimit;
      steadyFor = interval <= steadyInterval ? steadyFor + interval : 0;
      if (programLimit < adaptiveProgramLimit && steadyFor >= steadyWindow) {
        programLimit++;
        steadyFor = 0;
      }
      if (programLimit !== previous) performance.mark(`studio-room-shader-limit-${programLimit}`);
    }
    return now + pacedFrameBudget;
  }

  function trackMaterial(material: Material) {
    let tracked = trackedMaterials.get(material);
    if (!tracked) {
      tracked = { version: material.version, revision: 0 };
      trackedMaterials.set(material, tracked);
    } else if (tracked.version !== material.version) {
      tracked.version = material.version;
      tracked.revision++;
      if (catchUp) materials.delete(material);
    }
    return tracked;
  }

  function visibleVersion(object: Renderable) {
    const list = Array.isArray(object.material) ? object.material : [object.material];
    return (
      object.geometry.id +
      '/' +
      list
        .map((material) => {
          const tracked = trackMaterial(material);
          return `${material.id}/${tracked.revision}`;
        })
        .join(',')
    );
  }

  function frontVersion(object: Renderable) {
    const plainMesh =
      object.constructor === Mesh && object.onBeforeRender === Mesh.prototype.onBeforeRender;
    return `${plainMesh ? 'mesh' : object.id}/${visibleVersion(object)}`;
  }

  function updateFrontContext(target: WebGLRenderTarget | null, front: LiveFront) {
    const visibleLights: string[] = [];
    scene.traverseVisible((object) => {
      if (object instanceof Light && object.layers.test(camera.layers))
        visibleLights.push(lightVersion(object));
    });
    const context = [
      target?.texture.id,
      scene.environment?.id,
      camera.layers.mask,
      gl.shadowMap.enabled,
      gl.toneMapping,
      ...visibleLights,
    ].join('/');
    if (front.context === context) return;
    front.context = context;
    front.submitted.clear();
  }

  function compileFrontBatch(target: WebGLRenderTarget | null, batch: Renderable[]) {
    batch = warmupBatch(batch, target);
    if (!batch.length) return Promise.resolve(group);
    const front = liveFront;
    if (front) {
      updateFrontContext(target, front);
      for (const object of batch) visibleVersion(object);
    }
    const previous = gl.getRenderTarget();
    try {
      gl.setRenderTarget(target);
      group.children.push(...batch);
      const linking = gl.compileAsync(group, camera, scene);
      if (front) {
        for (const object of batch) {
          for (const material of Array.isArray(object.material)
            ? object.material
            : [object.material])
            trackedMaterials.get(material)!.version = material.version;
          front.submitted.add(frontVersion(object));
        }
      }
      return linking;
    } finally {
      group.children.length = 0;
      gl.setRenderTarget(previous);
    }
  }

  function reconcileFront(target: WebGLRenderTarget | null, revision: number, final = false) {
    const front = liveFront;
    if (!front || frontQueue.length || disposed) return true;
    if (front.linking) return false;
    const now = performance.now();
    if (!final && front.revision === revision && now - front.scannedAt < liveFrontScanInterval)
      return true;
    front.revision = revision;
    front.scannedAt = now;
    scene.updateMatrixWorld();
    view.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    updateFrontContext(target, front);
    const batch: Renderable[] = [];
    const selected = new Set<string>();
    scene.traverseVisible((object) => {
      if (
        batch.length === liveFrontBatchLimit ||
        !renderable(object) ||
        !object.layers.test(camera.layers) ||
        hasPreviewProgram(object, target) ||
        (object.frustumCulled && !view.intersectsObject(object))
      )
        return;
      const version = frontVersion(object);
      if (front.submitted.has(version) || selected.has(version)) return;
      selected.add(version);
      batch.push(object);
    });
    if (!batch.length) return true;
    front.linking = true;
    const finish = () => {
      front.linking = false;
    };
    try {
      void compileFrontBatch(target, batch).then(finish, finish);
    } catch {
      liveFront = undefined;
      return true;
    }
    return false;
  }

  function collectMaps(object: Renderable, destination: Set<Texture>) {
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      let textures = materials.get(material);
      if (!textures) {
        textures = Object.values(material).filter(
          (value): value is Texture =>
            value instanceof Texture && !value.isRenderTargetTexture && value.image,
        );
        materials.set(material, textures);
      }
      for (const texture of textures) {
        if (destination === frontMaps) maps.delete(texture);
        else if (frontMaps.has(texture)) continue;
        destination.add(texture);
      }
    }
  }

  function scan(front?: Frustum, root: Object3D = scene) {
    const visit = (object: Object3D) => {
      if (!renderable(object)) return;
      const version = Array.isArray(object.material)
        ? object.material.map(materialVersion).join(',')
        : materialVersion(object.material);
      if (seen.get(object) === version) return;
      seen.set(object, version);
      if (front && (!object.frustumCulled || front.intersectsObject(object))) {
        frontQueue.push(object);
        collectMaps(object, frontMaps);
      } else {
        queue.push(object);
        collectMaps(object, maps);
      }
    };
    if (front) root.traverseVisible(visit);
    else traverseWarmable(root, visit);
  }

  function residentMap(texture: Texture) {
    if (
      (texture.constructor !== Texture && texture.constructor !== CanvasTexture) ||
      texture.isRenderTargetTexture ||
      !texture.source.dataReady ||
      !gl.properties.has(texture)
    )
      return false;
    const resident = gl.properties.get(texture) as {
      __webglTexture?: WebGLTexture | null;
      __version?: number;
    };
    return !!resident.__webglTexture && resident.__version === texture.version;
  }

  const internedText = new Map<string, number>();

  function internKey(text: string) {
    let id = internedText.get(text);
    if (id === undefined) {
      id = internedText.size + 1;
      internedText.set(text, id);
    }
    return id;
  }

  const shaderMapFields = [
    'map',
    'alphaMap',
    'aoMap',
    'bumpMap',
    'displacementMap',
    'emissiveMap',
    'envMap',
    'lightMap',
    'metalnessMap',
    'normalMap',
    'roughnessMap',
    'clearcoatMap',
    'clearcoatRoughnessMap',
    'clearcoatNormalMap',
    'sheenColorMap',
    'sheenRoughnessMap',
    'specularIntensityMap',
    'specularColorMap',
    'thicknessMap',
    'transmissionMap',
    'iridescenceMap',
    'iridescenceThicknessMap',
    'anisotropyMap',
    'gradientMap',
    'matcap',
  ] as const;

  function definesKey(defines?: Record<string, unknown>) {
    if (!defines) return '';
    const entries = Object.entries(defines);
    if (!entries.length) return '';
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return entries.map(([k, v]) => `${k}=${String(v)}`).join(',');
  }

  function materialShaderKey(material: Material) {
    const customKey = material.customProgramCacheKey();
    const record = material as unknown as Record<string, unknown>;
    const defines = definesKey(record.defines as Record<string, unknown> | undefined);
    const commonFlags =
      (material.side & 3) |
      (material.transparent ? 4 : 0) |
      (material.alphaTest > 0 ? 8 : 0) |
      (material.alphaHash ? 16 : 0) |
      (material.premultipliedAlpha ? 32 : 0) |
      (material.vertexColors ? 64 : 0) |
      (material.toneMapped ? 128 : 0) |
      (material.dithering ? 256 : 0) |
      (record.fog ? 512 : 0) |
      (record.flatShading ? 1024 : 0) |
      (record.wireframe ? 2048 : 0) |
      (material.clippingPlanes?.length ? 4096 : 0) |
      (record.lights ? 8192 : 0);

    if (material instanceof ShaderMaterial) {
      return `S/${material.type}/${customKey}/${internKey(material.vertexShader)}/${internKey(
        material.fragmentShader,
      )}/${material.glslVersion ?? ''}/${commonFlags}/${defines}`;
    }

    let mapBits = 0;
    for (let i = 0; i < shaderMapFields.length; i++) {
      if (record[shaderMapFields[i]]) mapBits |= 1 << i;
    }
    const mapChannel = (record.map as Texture | null | undefined)?.channel ?? 0;
    const aoChannel = (record.aoMap as Texture | null | undefined)?.channel ?? 0;
    const lightChannel = (record.lightMap as Texture | null | undefined)?.channel ?? 0;
    const envMapping = (record.envMap as Texture | null | undefined)?.mapping ?? 0;
    const normalMapType = record.normalMap ? Number(record.normalMapType ?? 0) : 0;
    const physicalFlags =
      (Number(record.clearcoat ?? 0) > 0 ? 1 : 0) |
      (Number(record.sheen ?? 0) > 0 ? 2 : 0) |
      (Number(record.transmission ?? 0) > 0 ? 4 : 0) |
      (Number(record.iridescence ?? 0) > 0 ? 8 : 0) |
      (Number(record.anisotropy ?? 0) > 0 ? 16 : 0) |
      (Number(record.dispersion ?? 0) > 0 ? 32 : 0) |
      (Number(record.thickness ?? 0) > 0 ? 64 : 0);
    const compileHook =
      !customKey && material.onBeforeCompile !== Material.prototype.onBeforeCompile
        ? internKey(material.onBeforeCompile.toString())
        : 0;

    return `${material.type}/${customKey}/${compileHook}/${commonFlags}/${mapBits}/${physicalFlags}/${mapChannel}:${aoChannel}:${lightChannel}:${envMapping}:${normalMapType}/${material.shadowSide ?? ''}/${defines}`;
  }

  function compileSignature(object: Renderable) {
    const list = Array.isArray(object.material) ? object.material : [object.material];
    const attrs = object.geometry.attributes;
    const morph = object.geometry.morphAttributes;
    const geoFlags =
      (attrs.color ? (attrs.color.itemSize === 4 ? 3 : 1) : 0) |
      (attrs.tangent ? 4 : 0) |
      (attrs.normal ? 8 : 0) |
      (attrs.uv ? 16 : 0) |
      (attrs.uv1 ? 32 : 0) |
      (attrs.uv2 ? 64 : 0) |
      (attrs.skinIndex ? 128 : 0) |
      (morph?.position?.length ? 256 : 0) |
      (morph?.normal?.length ? 512 : 0);
    const instancing = object instanceof InstancedMesh ? (object.instanceColor ? 2 : 1) : 0;
    return `${object.constructor.name}/${instancing}/${Number(object.receiveShadow)}/${
      object.layers.mask
    }/${geoFlags}/${list.map(materialShaderKey).join('|')}`;
  }

  function frontSignature(object: Renderable) {
    const list = Array.isArray(object.material) ? object.material : [object.material];
    const attrs = object.geometry.attributes;
    const geoFlags =
      (attrs.color ? 1 : 0) |
      (attrs.tangent ? 2 : 0) |
      (attrs.normal ? 4 : 0) |
      (attrs.uv1 ? 8 : 0);
    return `${object.constructor.name}/${Number(object.receiveShadow)}/${geoFlags}/${list
      .map(materialVersion)
      .join(',')}`;
  }

  function uploadableMap(texture: Texture) {
    if (!texture.version || texture.isRenderTargetTexture || !texture.source?.dataReady)
      return false;
    const typed = texture as Texture & {
      isCompressedTexture?: boolean;
      isDataTexture?: boolean;
      isCubeTexture?: boolean;
    };
    if (typed.isCompressedTexture) {
      return Array.isArray(texture.mipmaps) && texture.mipmaps.length > 0;
    }
    if (typed.isDataTexture) {
      const dataImage = texture.image as
        | { width?: number; height?: number; data?: ArrayBufferView }
        | undefined;
      return Boolean(dataImage && dataImage.width && dataImage.height && dataImage.data);
    }
    if (typed.isCubeTexture) {
      return Array.isArray(texture.image) && texture.image.length === 6;
    }
    const image = texture.image as unknown;
    if (!image) return false;
    if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) {
      return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
    }
    if (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) {
      return image.width > 0 && image.height > 0;
    }
    if (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas) {
      return image.width > 0 && image.height > 0;
    }
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
      return image.width > 0 && image.height > 0;
    }
    if (typeof HTMLVideoElement !== 'undefined' && image instanceof HTMLVideoElement) {
      return image.readyState >= 2;
    }
    return false;
  }

  function countReadyTextures(textures: Set<Texture>) {
    const canCheckResident = !!(gl.properties && (pruneResidentMaps || !isolated));
    let ready = 0;
    for (const texture of textures) {
      if (uploadableMap(texture) && !(canCheckResident && residentMap(texture))) ready++;
    }
    return ready;
  }

  function uploadBudget(textures: Set<Texture>, budget: number, maxCount = Infinity) {
    const until = performance.now() + budget;
    const canCheckResident = !!(gl.properties && (pruneResidentMaps || !isolated));
    let uploaded = 0;
    for (const texture of textures) {
      textures.delete(texture);
      if (!uploadableMap(texture) || (canCheckResident && residentMap(texture))) continue;
      gl.initTexture(texture);
      uploaded++;
      if (uploaded >= maxCount || performance.now() >= until) break;
    }
    return { uploaded, done: textures.size === 0 };
  }

  function upload(textures: Set<Texture>, budget: number) {
    return uploadBudget(textures, budget).done;
  }

  function uploadSmallFrontMaps() {
    const start = performance.now();
    const until = start + smallMapBatchBudget;
    let count = 0;
    let bytes = 0;
    for (const texture of frontMaps) {
      if (!uploadableMap(texture) || residentMap(texture)) {
        frontMaps.delete(texture);
        continue;
      }
      const nextBytes = smallMapBytes(texture);
      if (count && (bytes + nextBytes > smallMapBatchBytes || performance.now() >= until)) break;
      frontMaps.delete(texture);
      gl.initTexture(texture);
      bytes += nextBytes;
      if (++count >= smallMapBatchLimit || bytes > smallMapBatchBytes) break;
    }
    if (count > 1)
      performance.measure(`studio-room-small-map-batch-${++smallMapBatches}-${count}-${bytes}`, {
        start,
        end: performance.now(),
      });
  }

  function updateContext(target: WebGLRenderTarget | null, visibleLights: string[]) {
    const lightKey = visibleLights.join(',');
    if (environment !== scene.environment || surface !== target || lights !== lightKey) {
      seen = new WeakMap();
      partial = new WeakMap();
      bgSignatures.clear();
      environment = scene.environment;
      surface = target;
      lights = lightKey;
    }
  }

  function lightVersion(light: Light) {
    return `${light.id}/${Number(light.castShadow)}`;
  }

  function updateVisible(target: WebGLRenderTarget | null, revision: number, now: number) {
    scene.updateMatrixWorld();
    view.setFromProjectionMatrix(
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const lightsInView: string[] = [];
    const candidates: Renderable[] = [];
    scene.traverseVisible((object) => {
      if (!object.layers.test(camera.layers)) return;
      if (object instanceof Light) {
        lightsInView.push(lightVersion(object));
      } else if (
        !subtrees &&
        renderable(object) &&
        (!object.frustumCulled || view.intersectsObject(object))
      ) {
        candidates.push(object);
      }
    });
    if (subtrees) {
      const outside: Renderable[] = [];
      for (const root of subtrees) {
        if (!shownInScene(root)) continue;
        root.traverseVisible((object) => {
          if (!renderable(object) || !object.layers.test(camera.layers)) return;
          const inView = !object.frustumCulled || view.intersectsObject(object);
          (inView ? candidates : outside).push(object);
        });
      }
      candidates.push(...outside);
    }
    updateContext(target, lightsInView);
    visible = candidates.filter((object) => seen.get(object) !== visibleVersion(object));
    visibleOffset = 0;
    visibleAt = now;
    detailRevision = revision;
  }

  function shownInScene(root: Object3D) {
    for (let parent: Object3D | null = root; parent?.visible; parent = parent.parent)
      if (parent === scene) return true;
    return false;
  }

  function trackPrograms(previous?: ReadonlySet<LinkedProgram>) {
    let added = 0;
    for (const program of gl.info.programs ?? []) {
      if (knownPrograms.has(program) || previous?.has(program)) continue;
      knownPrograms.add(program);
      programs.add(program);
      added++;
    }
    return added;
  }

  function reflectPrograms(until: number) {
    for (const program of programs) {
      if (!program.program || program.isReady?.() !== false) {
        programs.delete(program);
        if (program.program) program.getUniforms();
      }
      if (performance.now() >= until) break;
    }
  }

  function compilePasses() {
    const previous = gl.getRenderTarget();
    const probe = new Scene();
    const screenCamera = new OrthographicCamera();
    const screenGeometry = new PlaneGeometry(2, 2).deleteAttribute('normal');
    const end = pacePrograms || isolated ? nextPass + 1 : passes.length;
    try {
      for (; nextPass < end; nextPass++) {
        const pass = passes[nextPass];
        const screen = new Mesh(screenGeometry, pass.material);
        probe.add(screen);
        gl.setRenderTarget(pass.target);
        gl.compile(probe, screenCamera);
        probe.remove(screen);
      }
      trackPrograms();
    } finally {
      gl.setRenderTarget(previous);
      screenGeometry.dispose();
    }
  }

  function compileObjects(target: WebGLRenderTarget | null, batch: Renderable[]) {
    batch = warmupBatch(batch, target);
    if (!batch.length) return 0;
    const previous = gl.getRenderTarget();
    const face = subtrees ? gl.getActiveCubeFace() : undefined;
    const mip = subtrees ? gl.getActiveMipmapLevel() : undefined;
    const previousPrograms = subtrees ? new Set<LinkedProgram>(gl.info.programs ?? []) : undefined;
    try {
      gl.setRenderTarget(target);
      group.children.push(...batch);
      if (catchUp || subtrees)
        group.traverse((object) => {
          if (renderable(object)) visibleVersion(object);
        });
      const compiled = gl.compile(group, camera, scene);
      for (const material of compiled) {
        const tracked = trackedMaterials.get(material);
        if (tracked) tracked.version = material.version;
      }
      return trackPrograms(previousPrograms);
    } finally {
      group.children.length = 0;
      gl.setRenderTarget(previous, face, mip);
    }
  }

  function compileVisibleBatch(target: WebGLRenderTarget | null, batch: Renderable[]) {
    compileObjects(target, batch);
    for (const object of batch) {
      seen.set(object, visibleVersion(object));
      if (!subtrees) collectMaps(object, frontMaps);
    }
  }

  function compileVisible(target: WebGLRenderTarget | null) {
    const count = subtrees ? batchLimit - programs.size : 32;
    const end = Math.min(visibleOffset + count, visible.length);
    compileVisibleBatch(target, visible.slice(visibleOffset, end));
    visibleOffset = end;
  }

  function compilePaced(
    objects: Renderable[],
    index: number,
    target: WebGLRenderTarget | null,
    until: number,
    complete?: (object: Renderable) => void,
  ) {
    while (programs.size < programLimit && index < objects.length) {
      if (performance.now() >= until) break;
      const object = objects[index];
      if (!object.parent) {
        seen.delete(object);
        partial.delete(object);
        index++;
        continue;
      }
      const original = object.material;
      const list = Array.isArray(original) ? original : [original];
      const version = visibleVersion(object);
      let progress = partial.get(object);
      if (progress?.version !== version) {
        progress = { version, nextMaterial: 0 };
        partial.set(object, progress);
      }
      const material = list[progress.nextMaterial];
      if (!material) {
        partial.delete(object);
        complete?.(object);
        index++;
        continue;
      }
      const variants =
        material.transparent && material.side === DoubleSide && !material.forceSinglePass ? 2 : 1;
      if (programs.size + variants > programLimit) break;
      let added;
      try {
        object.material = material;
        added = compileObjects(target, [object]);
      } finally {
        object.material = original;
      }
      if (++progress.nextMaterial === list.length) {
        partial.delete(object);
        complete?.(object);
        index++;
      }
      if (added) break;
    }
    return index;
  }

  function prepareVisible(
    target: WebGLRenderTarget | null,
    revision: number,
    drawPending?: () => void,
  ) {
    const now = performance.now();
    if (
      detailRevision !== revision ||
      environment !== scene.environment ||
      surface !== target ||
      now - visibleAt >= 150 ||
      (visibleOffset === visible.length && programs.size === 0 && frontMaps.size === 0)
    )
      updateVisible(target, revision, now);

    if (
      !programs.size &&
      visibleOffset === visible.length &&
      !frontMaps.size &&
      nextPass === passes.length
    ) {
      if (subtrees) {
        if (warmingSubtrees) performance.mark('studio-workbench-warm-end');
        warmingSubtrees = false;
        return true;
      }
      scene.traverseVisible((object) => {
        if (!renderable(object) || seen.get(object) !== visibleVersion(object)) return;
        const list = Array.isArray(object.material) ? object.material : [object.material];
        seen.set(object, list.map(materialVersion).join(','));
      });
      return true;
    }

    if (pacePrograms) {
      drawPending?.();
      const until = budgetAfterDraw();
      trackPrograms();
      reflectPrograms(until);
      if (programs.size < programLimit && performance.now() < until) {
        if (nextPass < passes.length) compilePasses();
        else
          visibleOffset = compilePaced(visible, visibleOffset, target, until, (object) => {
            seen.set(object, visibleVersion(object));
            collectMaps(object, frontMaps);
          });
      }
      if (!programs.size && frontMaps.size && performance.now() < until)
        upload(frontMaps, until - performance.now());
      return false;
    }

    if (isolated) {
      if (nextPass < passes.length) compilePasses();
      else if (programs.size < batchLimit && visibleOffset < visible.length) compileVisible(target);
      else if (programs.size) reflectPrograms(performance.now() + 3);
      else if (batchSmallMaps && frontMaps.size) uploadSmallFrontMaps();
      else if (frontMaps.size) upload(frontMaps, 0);
      return false;
    }

    if (subtrees && !warmingSubtrees) {
      warmingSubtrees = true;
      performance.mark('studio-workbench-warm-start');
    }
    if (nextPass < passes.length) compilePasses();
    else if (programs.size < batchLimit && visibleOffset < visible.length) compileVisible(target);
    const until = performance.now() + 3;
    reflectPrograms(until);
    if (frontMaps.size && performance.now() < until) upload(frontMaps, until - performance.now());
    return false;
  }

  return {
    uploadFront: () => upload(frontMaps, 8),
    uploadFrontBudget(budgetMs: number, maxCount = Infinity) {
      if (frontMaps.size > totalFrontMaps) totalFrontMaps = frontMaps.size;
      const { uploaded, done } = uploadBudget(frontMaps, budgetMs, maxCount);
      return {
        done,
        uploaded,
        remaining: frontMaps.size,
        total: Math.max(1, totalFrontMaps),
      };
    },
    enqueueTexture(texture: Texture) {
      if (disposed || frontMaps.has(texture)) return;
      if (gl.properties && residentMap(texture)) return;
      maps.add(texture);
    },
    uploadAll(budgetMs: number) {
      if (frontMaps.size) {
        for (const texture of frontMaps) maps.add(texture);
        frontMaps.clear();
      }
      if (maps.size > totalUploadMaps) totalUploadMaps = maps.size;
      const done = upload(maps, budgetMs);
      return { done, remaining: maps.size, total: Math.max(1, totalUploadMaps) };
    },
    async compileVisible(
      target: WebGLRenderTarget | null,
      onProgress?: (ratio: number) => void,
      options?: {
        stepSize?: number;
        excludeZones?: ReadonlySet<string>;
        includeNonExcludedVisible?: boolean;
      },
    ) {
      scene.updateMatrixWorld();
      view.setFromProjectionMatrix(
        projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      const excludeZones = options?.excludeZones;
      const includeNonExcludedVisible = options?.includeNonExcludedVisible ?? false;
      const compileQueue: Renderable[] = [];
      const visit = (object: Object3D) => {
        if (object.userData.studioZoneGated === true) return;
        if (
          !object.visible &&
          !(includeNonExcludedVisible && object.userData.studioZoneCulled === true)
        ) {
          return;
        }
        if (excludeZones && excludeZones.size > 0) {
          const zone = object.userData.studioZone as string | undefined;
          if (zone && excludeZones.has(zone)) return;
        }
        if (renderable(object) && object.layers.test(camera.layers)) {
          const culled =
            !includeNonExcludedVisible && object.frustumCulled && !view.intersectsObject(object);
          if (!culled) {
            const version = Array.isArray(object.material)
              ? object.material.map(materialVersion).join(',')
              : materialVersion(object.material);
            if (seen.get(object) !== version) {
              seen.set(object, version);
              collectMaps(object, frontMaps);
              if (object.parent && !hasPreviewProgram(object, target)) {
                const signature = compileSignature(object);
                if (!bgSignatures.has(signature)) {
                  bgSignatures.add(signature);
                  compileQueue.push(object);
                }
              }
            }
          }
        }
        const children = object.children;
        for (let i = 0; i < children.length; i++) visit(children[i]);
      };
      visit(scene);
      const total = compileQueue.length;
      if (!total) {
        if (inflightCompileAll.size) await Promise.all([...inflightCompileAll]);
        if (!disposed) onProgress?.(1);
        return;
      }
      const canAsync =
        typeof gl.compileAsync === 'function' &&
        Boolean(gl.extensions?.has('KHR_parallel_shader_compile'));
      const stepSize = options?.stepSize ?? (canAsync ? 12 : 4);
      let completed = 0;
      const batches: Promise<unknown>[] = [];
      for (let index = 0; index < total; index += stepSize) {
        if (index > 0 || !canAsync)
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (disposed) return;
        const batch = compileQueue.slice(index, index + stepSize);
        const revealed: Renderable[] = [];
        for (const object of batch) {
          if (!object.visible) {
            object.visible = true;
            revealed.push(object);
          }
          group.children.push(object);
        }
        const previous = gl.getRenderTarget();
        gl.setRenderTarget(target);
        let linking: Promise<unknown> | undefined;
        try {
          if (canAsync) linking = gl.compileAsync(group, camera, scene);
          else gl.compile(group, camera, scene);
        } finally {
          for (const object of revealed) object.visible = false;
          group.children.length = 0;
          gl.setRenderTarget(previous);
        }
        if (linking) {
          const tracked = linking
            .catch(() => {})
            .finally(() => {
              inflightCompileAll.delete(tracked);
              if (disposed) return;
              completed = Math.min(total, completed + batch.length);
              onProgress?.(completed / total);
            });
          inflightCompileAll.add(tracked);
          batches.push(tracked);
        } else {
          completed = Math.min(total, completed + batch.length);
          onProgress?.(completed / total);
        }
      }
      if (batches.length) await Promise.all(batches);
      if (inflightCompileAll.size) await Promise.all([...inflightCompileAll]);
      if (!disposed) onProgress?.(1);
    },
    async compileAll(target: WebGLRenderTarget | null, onProgress?: (ratio: number) => void) {
      scene.updateMatrixWorld();
      scan();
      const compileQueue: Renderable[] = [];
      for (let i = offset; i < queue.length; i++) {
        const object = queue[i];
        if (!object.parent || hasPreviewProgram(object, target)) continue;
        const signature = compileSignature(object);
        if (bgSignatures.has(signature)) continue;
        bgSignatures.add(signature);
        compileQueue.push(object);
      }
      offset = queue.length = 0;
      const total = compileQueue.length;
      if (!total) {
        if (inflightCompileAll.size) await Promise.all([...inflightCompileAll]);
        if (!disposed) onProgress?.(1);
        return;
      }
      const canAsync =
        typeof gl.compileAsync === 'function' &&
        Boolean(gl.extensions?.has('KHR_parallel_shader_compile'));
      const stepSize = canAsync ? 64 : 16;
      let completed = 0;
      const batches: Promise<unknown>[] = [];
      for (let index = 0; index < total; index += stepSize) {
        if (index > 0 || !canAsync)
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (disposed) return;
        const batch = compileQueue.slice(index, index + stepSize);
        const revealed: Renderable[] = [];
        for (const object of batch) {
          if (!object.visible) {
            object.visible = true;
            revealed.push(object);
          }
          group.children.push(object);
        }
        const previous = gl.getRenderTarget();
        gl.setRenderTarget(target);
        let linking: Promise<unknown> | undefined;
        try {
          if (canAsync) linking = gl.compileAsync(group, camera, scene);
          else gl.compile(group, camera, scene);
        } finally {
          for (const object of revealed) object.visible = false;
          group.children.length = 0;
          gl.setRenderTarget(previous);
        }
        if (linking) {
          const tracked = linking
            .catch(() => {})
            .finally(() => {
              inflightCompileAll.delete(tracked);
              if (disposed) return;
              completed = Math.min(total, completed + batch.length);
              onProgress?.(completed / total);
            });
          inflightCompileAll.add(tracked);
          batches.push(tracked);
        } else {
          completed = Math.min(total, completed + batch.length);
          onProgress?.(completed / total);
        }
      }
      if (batches.length) await Promise.all(batches);
      if (inflightCompileAll.size) await Promise.all([...inflightCompileAll]);
      if (!disposed) onProgress?.(1);
    },
    prepareVisible,
    reconcileFront,
    async front(target: WebGLRenderTarget | null, live = false) {
      if (catchUp) {
        updateVisible(target, -1, performance.now());
        for (const object of visible) {
          frontQueue.push(object);
          collectMaps(object, frontMaps);
        }
      } else {
        if (live) {
          liveFront = {
            submitted: new Set(),
            context: '',
            linking: false,
            revision: -1,
            scannedAt: Number.NEGATIVE_INFINITY,
          };
        }
        scene.updateMatrixWorld();
        scan(
          new Frustum().setFromProjectionMatrix(
            new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
          ),
        );
      }
      let compileQueue = frontQueue;
      if (!catchUp && frontQueue.length > 1) {
        const unique = new Set<string>();
        compileQueue = [];
        for (const object of frontQueue) {
          const signature = frontSignature(object);
          if (unique.has(signature)) continue;
          unique.add(signature);
          compileQueue.push(object);
        }
      }
      const stepSize = catchUp ? 48 : 128;
      const batches: Promise<unknown>[] = [];
      for (let index = 0; index < compileQueue.length; index += stepSize) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (disposed) return;
        const batch = compileQueue.slice(index, index + stepSize);
        if (catchUp) {
          const visibleLights: string[] = [];
          scene.traverseVisible((object) => {
            if (object instanceof Light && object.layers.test(camera.layers))
              visibleLights.push(lightVersion(object));
          });
          updateContext(target, visibleLights);
          compileVisibleBatch(target, batch);
          continue;
        }
        batches.push(compileFrontBatch(target, batch));
      }
      frontQueue.length = 0;
      if (catchUp) {
        visible = [];
        visibleAt = Number.NEGATIVE_INFINITY;
      }
      await Promise.all(batches);
    },
    dispose() {
      disposed = true;
      bgLinking = false;
      bgSignatures.clear();
      inflightCompileAll.clear();
      liveFront = undefined;
      frontQueue.length = queue.length = 0;
      maps.clear();
      frontMaps.clear();
      programs.clear();
      visible = [];
    },
    scan: () => scan(),
    scanSubtree: (subtree: Object3D) => scan(undefined, subtree),
    stepIdle(
      target: WebGLRenderTarget | null,
      options?: {
        paused?: boolean;
        maxCompileBatch?: number;
        maxTextures?: number;
        textureBudgetMs?: number;
      },
    ) {
      liveFront = undefined;
      const paused = options?.paused ?? false;
      if (paused || disposed) {
        const readyTexturesPending = countReadyTextures(maps);
        return {
          compiled: 0,
          uploaded: 0,
          linking: bgLinking,
          pendingShaders: Math.max(0, queue.length - offset),
          pendingTextures: maps.size,
          readyTexturesPending,
          gpuReadyForZone: false,
          idleDone: false,
        };
      }
      let compiled = 0;
      let uploaded = 0;
      let ranSyncCompile = false;
      if (!bgLinking && offset < queue.length) {
        const canAsync =
          typeof gl.compileAsync === 'function' &&
          Boolean(gl.extensions?.has('KHR_parallel_shader_compile'));
        const batchCap = options?.maxCompileBatch ?? (canAsync ? 2 : 1);
        const revealed: Renderable[] = [];
        while (offset < queue.length && group.children.length < batchCap) {
          const object = queue[offset++];
          if (!object.parent || hasPreviewProgram(object, target)) continue;
          const sig = compileSignature(object);
          if (bgSignatures.has(sig)) continue;
          bgSignatures.add(sig);
          if (!object.visible) {
            object.visible = true;
            revealed.push(object);
          }
          group.children.push(object);
        }
        if (group.children.length) {
          compiled = group.children.length;
          const previous = gl.getRenderTarget();
          gl.setRenderTarget(target);
          try {
            if (canAsync) {
              bgLinking = true;
              const linking = gl.compileAsync(group, camera, scene);
              const finish = () => {
                bgLinking = false;
              };
              void linking.then(finish, finish);
            } else {
              ranSyncCompile = true;
              gl.compile(group, camera, scene);
            }
          } finally {
            for (const object of revealed) object.visible = false;
            group.children.length = 0;
            gl.setRenderTarget(previous);
          }
        }
        if (offset === queue.length) offset = queue.length = 0;
      }
      // Overlap texture uploads with async shader linking (and whenever shaders are drained).
      if (!ranSyncCompile && maps.size) {
        const maxTextures = options?.maxTextures ?? 2;
        const textureBudgetMs = options?.textureBudgetMs ?? 2;
        uploaded = uploadBudget(maps, textureBudgetMs, maxTextures).uploaded;
      }
      const pendingShaders = Math.max(0, queue.length - offset);
      const pendingTextures = maps.size;
      const readyTexturesPending = countReadyTextures(maps);
      const gpuReadyForZone = !bgLinking && pendingShaders === 0 && readyTexturesPending === 0;
      return {
        compiled,
        uploaded,
        linking: bgLinking,
        pendingShaders,
        pendingTextures,
        readyTexturesPending,
        gpuReadyForZone,
        idleDone: !bgLinking && pendingShaders === 0 && pendingTextures === 0,
      };
    },
    step(target: WebGLRenderTarget | null, paused = false) {
      liveFront = undefined;
      if (paused) return;
      if (pacePrograms) {
        const until = budgetAfterDraw();
        trackPrograms();
        reflectPrograms(until);
        offset = compilePaced(queue, offset, target, until);
        if (offset === queue.length) offset = queue.length = 0;
        if (!programs.size && maps.size && performance.now() < until)
          upload(maps, until - performance.now());
        return;
      }
      if (offset < queue.length) {
        if (bgLinking) return;
        const canAsync =
          typeof gl.compileAsync === 'function' &&
          Boolean(gl.extensions?.has('KHR_parallel_shader_compile'));
        const batchCap = canAsync ? 12 : 3;
        const revealed: Renderable[] = [];
        while (offset < queue.length && group.children.length < batchCap) {
          const object = queue[offset++];
          if (!object.parent || hasPreviewProgram(object, target)) continue;
          const sig = compileSignature(object);
          if (bgSignatures.has(sig)) continue;
          bgSignatures.add(sig);
          if (!object.visible) {
            object.visible = true;
            revealed.push(object);
          }
          group.children.push(object);
        }
        if (group.children.length) {
          const previous = gl.getRenderTarget();
          gl.setRenderTarget(target);
          try {
            if (canAsync) {
              bgLinking = true;
              const linking = gl.compileAsync(group, camera, scene);
              const finish = () => {
                bgLinking = false;
              };
              void linking.then(finish, finish);
            } else {
              gl.compile(group, camera, scene);
            }
          } finally {
            for (const object of revealed) object.visible = false;
            group.children.length = 0;
            gl.setRenderTarget(previous);
          }
        }
        if (offset === queue.length) {
          offset = queue.length = 0;
        }
      } else if (maps.size) upload(maps, 2);
    },
  };
}

export type PrewarmPhase = 'p0' | 'p1' | 'p2' | 'complete';
export type PrewarmZoneSweep = 'east-workshop' | 'south-rear' | 'west-window';
export type PrewarmBoostTarget = 'bench' | 'gear' | 'cabinet' | 'window';
export type PrewarmRearArea = 'desk' | 'bench' | 'gear' | 'cabinet';

export type ProgressivePrewarmConfig = {
  interactionCooldownMs?: number;
  preloadAllWindowCities: boolean;
  p1Zones?: readonly PrewarmZoneSweep[];
  startP1: (boostArea?: PrewarmRearArea) => Promise<void>;
  startP2: (options: { preloadAllWindowCities: boolean }) => Promise<void>;
  onBoost?: (target: PrewarmBoostTarget) => void;
  now?: () => number;
};

type IdleTaskEntry = {
  priority: number;
  zone?: PrewarmZoneSweep;
  task: () => void;
};

function boostTargetToZone(target: PrewarmBoostTarget): PrewarmZoneSweep {
  if (target === 'bench') return 'east-workshop';
  if (target === 'window') return 'west-window';
  return 'south-rear';
}

export function createProgressivePrewarmScheduler(config: ProgressivePrewarmConfig) {
  const cooldownMs = config.interactionCooldownMs ?? 160;
  const p1Zones = config.p1Zones ?? [];
  const now = config.now ?? (() => performance.now());
  let phase: PrewarmPhase = 'p0';
  let p1Started = false;
  let p1Done = false;
  let p2Started = false;
  let p2Done = false;
  let disposed = false;
  let wasInteracting = false;
  let interactionReleasedAt = 0;
  let boostedRearArea: PrewarmRearArea | undefined;
  const boostedZones = new Set<PrewarmZoneSweep>();
  const boostedTargets = new Set<PrewarmBoostTarget>();
  const idleTasks: IdleTaskEntry[] = [];
  const pendingSweeps: PrewarmZoneSweep[] = [];
  const sweptZones = new Set<PrewarmZoneSweep>();

  function allP1ZonesSwept(): boolean {
    for (let i = 0; i < p1Zones.length; i++) {
      if (!sweptZones.has(p1Zones[i])) return false;
    }
    return true;
  }

  function triggerP2() {
    if (disposed || p2Started) return;
    p2Started = true;
    if (phase === 'p1' && p1Done) phase = 'p2';
    void Promise.resolve(config.startP2({ preloadAllWindowCities: config.preloadAllWindowCities }))
      .catch(() => {})
      .finally(() => {
        if (disposed) return;
        p2Done = true;
      });
  }

  function maybeTriggerP2() {
    if (disposed || p2Started || !p1Done || !allP1ZonesSwept()) return;
    if (phase === 'p1') phase = 'p2';
    triggerP2();
  }

  function triggerP1() {
    if (disposed || p1Started) return;
    p1Started = true;
    phase = 'p1';
    void Promise.resolve(config.startP1(boostedRearArea))
      .catch(() => {})
      .finally(() => {
        if (disposed) return;
        p1Done = true;
        maybeTriggerP2();
      });
  }

  function canRunBackgroundWork(interacting: boolean, paused: boolean): boolean {
    if (disposed || paused) return false;
    if (interacting) {
      wasInteracting = true;
      interactionReleasedAt = 0;
      return false;
    }
    const current = now();
    if (wasInteracting) {
      wasInteracting = false;
      interactionReleasedAt = current;
      if (cooldownMs > 0) return false;
    }
    if (interactionReleasedAt > 0 && current - interactionReleasedAt < cooldownMs) {
      return false;
    }
    return true;
  }

  function promoteZone(zone: PrewarmZoneSweep) {
    boostedZones.add(zone);
    for (const entry of idleTasks) {
      if (entry.zone === zone && entry.priority < 100) entry.priority = 100;
    }
    idleTasks.sort((a, b) => b.priority - a.priority);
    const sweepIndex = pendingSweeps.indexOf(zone);
    if (sweepIndex > 0) {
      pendingSweeps.splice(sweepIndex, 1);
      pendingSweeps.unshift(zone);
    }
  }

  return {
    markP0Complete() {
      if (disposed || phase !== 'p0') return;
      triggerP1();
    },
    canRunBackgroundWork,
    enqueueIdleTask(task: () => void, options?: { priority?: number; zone?: PrewarmZoneSweep }) {
      if (disposed) return;
      const zone = options?.zone;
      const basePriority = options?.priority ?? 10;
      const priority = zone && boostedZones.has(zone) ? Math.max(basePriority, 100) : basePriority;
      const entry: IdleTaskEntry = { priority, zone, task };
      let insertAt = idleTasks.length;
      for (let i = 0; i < idleTasks.length; i++) {
        if (idleTasks[i].priority < priority) {
          insertAt = i;
          break;
        }
      }
      idleTasks.splice(insertAt, 0, entry);
    },
    runIdleSlice(
      interacting: boolean,
      paused: boolean,
      options?: { maxTasks?: number; budgetMs?: number },
    ) {
      if (!canRunBackgroundWork(interacting, paused) || !idleTasks.length) return 0;
      const maxTasks = options?.maxTasks ?? 1;
      const budgetMs = options?.budgetMs ?? 4;
      const start = now();
      let ran = 0;
      while (idleTasks.length > 0 && ran < maxTasks) {
        if (ran > 0 && now() - start >= budgetMs) break;
        const next = idleTasks.shift()!;
        next.task();
        ran++;
      }
      return ran;
    },
    markZoneReadyForSweep(zone: PrewarmZoneSweep) {
      if (disposed || sweptZones.has(zone) || pendingSweeps.includes(zone)) return;
      if (boostedZones.has(zone)) pendingSweeps.unshift(zone);
      else pendingSweeps.push(zone);
    },
    nextZoneSweep(
      interacting: boolean,
      paused: boolean,
      gpuIdle: boolean,
    ): PrewarmZoneSweep | null {
      if (!canRunBackgroundWork(interacting, paused) || !gpuIdle) return null;
      let pickIndex = -1;
      for (let i = 0; i < pendingSweeps.length; i++) {
        const candidate = pendingSweeps[i];
        if (!idleTasks.some((entry) => entry.zone === candidate)) {
          pickIndex = i;
          break;
        }
      }
      if (pickIndex < 0) return null;
      const next = pendingSweeps.splice(pickIndex, 1)[0];
      sweptZones.add(next);
      maybeTriggerP2();
      return next;
    },
    boost(target: PrewarmBoostTarget) {
      if (disposed) return;
      boostedTargets.add(target);
      const zone = boostTargetToZone(target);
      promoteZone(zone);
      if (target === 'bench' || target === 'gear' || target === 'cabinet') {
        boostedRearArea = target;
      } else if (target === 'window') {
        triggerP2();
      }
      config.onBoost?.(target);
    },
    checkComplete(gpuIdle: boolean) {
      if (disposed) return false;
      if (phase === 'complete') return true;
      if (
        p1Done &&
        p2Done &&
        allP1ZonesSwept() &&
        idleTasks.length === 0 &&
        pendingSweeps.length === 0 &&
        gpuIdle
      ) {
        phase = 'complete';
        return true;
      }
      return false;
    },
    dispose() {
      disposed = true;
      idleTasks.length = 0;
      pendingSweeps.length = 0;
    },
    state() {
      return {
        phase,
        p1Started,
        p1Done,
        p2Started,
        p2Done,
        pendingIdleTasks: idleTasks.length,
        pendingSweeps: [...pendingSweeps],
        sweptZones: [...sweptZones],
        boostedTargets: [...boostedTargets],
      };
    },
  };
}

export type ProgressivePrewarmScheduler = ReturnType<typeof createProgressivePrewarmScheduler>;

function hasLightDescendant(node: Object3D): boolean {
  if (node instanceof Light) return true;
  for (let i = 0; i < node.children.length; i++) {
    if (hasLightDescendant(node.children[i])) return true;
  }
  return false;
}

/**
 * Hides non-light prop subtrees of an un-warmed P1 zone so immediate 360° turns
 * render the already-compiled room shell at 0-stutter without changing active
 * `THREE.Light` counts (which would trigger full-scene shader recompilation).
 */
export function applyZoneGate(roots: readonly Object3D[], hiddenNodes: Set<Object3D>) {
  const hideSafe = (node: Object3D) => {
    if (node instanceof Light) return;
    if (!hasLightDescendant(node)) {
      if (node.visible || node.userData.studioZoneCulled === true) {
        node.visible = false;
        node.userData.studioZoneGated = true;
        hiddenNodes.add(node);
      }
      return;
    }
    for (let i = 0; i < node.children.length; i++) {
      hideSafe(node.children[i]);
    }
  };
  for (let i = 0; i < roots.length; i++) {
    hideSafe(roots[i]);
  }
}

/**
 * Releases gated prop subtrees once their zone has finished batching, async
 * shader compilation, texture upload, and silent warm sweep. Respects
 * `studioZoneCulled` so off-screen zones remain culled until in view.
 */
export function releaseZoneGate(hiddenNodes: Set<Object3D>) {
  for (const node of hiddenNodes) {
    delete node.userData.studioZoneGated;
    if (node.userData.studioZoneCulled !== true) {
      node.visible = true;
    }
  }
  hiddenNodes.clear();
}

/**
 * Temporarily restores gated nodes inside `subtree` while running visibility-sensitive
 * passes such as `batchStaticSubtree`, then re-hides them synchronously in `finally`.
 */
export function withZoneGateTemporarilyReleased<T>(subtree: Object3D, work: () => T): T {
  const restored: Object3D[] = [];
  subtree.traverse((node) => {
    if (!node.visible && node.userData.studioZoneGated === true) {
      node.visible = true;
      restored.push(node);
    }
  });
  try {
    return work();
  } finally {
    for (let i = 0; i < restored.length; i++) {
      const node = restored[i];
      if (node.userData.studioZoneGated === true) node.visible = false;
    }
  }
}
