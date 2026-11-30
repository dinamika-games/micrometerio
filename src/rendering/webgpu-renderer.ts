// The picture layer on WebGPU: the camera frame is copied into a texture on
// the GPU (no round trip through JavaScript), and one fragment shader draws
// the picture, the grid, the rectified view, the effects and the loupe
// (src/rendering/picture-shader.ts).

import { applyMat3, fitHomographyDlt, type Mat3 } from "../geometry/homography.ts";
import { DETECTIONS_AT, MAX_DETECTIONS, MAX_MARKERS, MIPMAP_SHADER, PICTURE_SHADER, UNIFORM_VEC4S } from "./picture-shader.ts";
import type { DetectionView, PictureRenderer, RenderScene } from "./scene.ts";

const UNIT_SQUARE = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/** Image px -> uv over the marker (0..1, as printed), scaled so that w > 0 in front; null if degenerate. */
function markerUv(detection: DetectionView): Mat3 | null {
  const h = fitHomographyDlt(detection.corners, UNIT_SQUARE);
  if (h === null) return null;
  const c = detection.corners.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
  const w = h[6] * c.x + h[7] * c.y + h[8];
  if (!Number.isFinite(applyMat3(h, c.x, c.y).x) || w === 0) return null;
  return (w > 0 ? h : h.map((v) => -v)) as unknown as Mat3;
}

export class WebGpuRenderer implements PictureRenderer {
  readonly kind = "webgpu" as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly pipeline: GPURenderPipeline;
  private readonly mipPipeline: GPURenderPipeline;
  private readonly uniforms: GPUBuffer;
  private readonly data = new Float32Array(UNIFORM_VEC4S * 4);
  private readonly sampler: GPUSampler;
  private texture: GPUTexture | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private uploadedVersion = -1;
  lost = false;

  private constructor(canvas: HTMLCanvasElement, device: GPUDevice, context: GPUCanvasContext, format: GPUTextureFormat) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    const module = device.createShaderModule({ code: PICTURE_SHADER });
    this.pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    const mipModule = device.createShaderModule({ code: MIPMAP_SHADER });
    this.mipPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mipModule, entryPoint: "vs" },
      fragment: { module: mipModule, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    this.uniforms = device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    device.lost.then(() => {
      this.lost = true;
    });
    this.ensureTexture(1, 1, 1);
  }

  /** A WebGPU renderer, or null where WebGPU is not available. */
  static async create(canvas: HTMLCanvasElement): Promise<WebGpuRenderer | null> {
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
    if (!gpu) return null;
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const context = canvas.getContext("webgpu");
      if (!context) return null;
      const format = gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: "opaque" });
      const renderer = new WebGpuRenderer(canvas, device, context, format);
      // Surface shader compilation errors now rather than as a black screen.
      const info = await renderer.pipeline.getBindGroupLayout(0);
      return info ? renderer : null;
    } catch (error) {
      console.warn("WebGPU unavailable:", error);
      return null;
    }
  }

  resize(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private ensureTexture(width: number, height: number, mips: number): void {
    if (this.texture && this.texture.width === width && this.texture.height === height && this.texture.mipLevelCount === mips) return;
    this.texture?.destroy();
    this.texture = this.device.createTexture({
      size: [width, height],
      format: "rgba8unorm",
      mipLevelCount: mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniforms } },
        { binding: 1, resource: this.texture.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
    this.uploadedVersion = -1;
  }

  private generateMipmaps(texture: GPUTexture): void {
    const encoder = this.device.createCommandEncoder();
    for (let level = 1; level < texture.mipLevelCount; level++) {
      const bind = this.device.createBindGroup({
        layout: this.mipPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
          { binding: 1, resource: this.sampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(this.mipPipeline);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private upload(scene: RenderScene): void {
    const source = scene.source;
    if (source === null) return;
    const live = source.live;
    const mips = live ? 1 : Math.floor(Math.log2(Math.max(source.width, source.height))) + 1;
    this.ensureTexture(source.width, source.height, mips);
    if (!live && this.uploadedVersion === source.version) return;
    const video = source.element as HTMLVideoElement;
    if (live && (video.readyState < 2 || video.videoWidth === 0)) return;
    this.device.queue.copyExternalImageToTexture({ source: source.element }, { texture: this.texture! }, [source.width, source.height]);
    if (mips > 1) this.generateMipmaps(this.texture!);
    this.uploadedVersion = source.version;
  }

  render(scene: RenderScene): void {
    if (this.lost) return;
    this.resize(scene.width, scene.height);
    this.upload(scene);
    const d = this.data;
    d.fill(0);
    const set = (vec: number, values: readonly number[]) => values.forEach((v, i) => (d[vec * 4 + i] = v));
    const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
    set(0, [scene.width, scene.height, scene.time, scene.mode === "flat" ? 1 : 0]);
    set(1, [scene.view.offsetX, scene.view.offsetY, scene.view.scale, scene.searching ? 1 : 0]);
    set(2, [scene.source?.width ?? 1, scene.source?.height ?? 1, scene.source ? 1 : 0, scene.mapping ? 1 : 0]);
    const h = scene.mapping?.imageToPlate ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const g = scene.mapping?.plateToImage ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    set(3, h.slice(0, 3));
    set(4, h.slice(3, 6));
    set(5, h.slice(6, 9));
    set(6, g.slice(0, 3));
    set(7, g.slice(3, 6));
    set(8, g.slice(6, 9));
    set(9, [scene.grid.minor, scene.grid.major, scene.grid.opacity, scene.grid.visible ? 1 : 0]);
    set(10, [...scene.grid.colour.map((c) => c / 255), 1.1 * dpr]);
    const plate = scene.plate;
    const sx = scene.printerScale.x;
    const sy = scene.printerScale.y;
    const s = (sx + sy) / 2;
    if (plate) {
      const o = plate.outline;
      set(11, [o.kind === "ring" ? 1 : 0, (o.kind === "ring" ? o.outerRadius : o.half) * s, o.kind === "ring" ? o.innerRadius * s : 0, scene.lockAge]);
    }
    const loupe = scene.loupe;
    set(12, loupe ? [loupe.centre.x, loupe.centre.y, loupe.radius, loupe.magnification] : [0, 0, 0, 0]);
    const markers = scene.markers.slice(0, MAX_MARKERS);
    set(13, [loupe?.source.x ?? 0, loupe?.source.y ?? 0, dpr, markers.length]);
    set(14, [sx, sy, 0, 0]);
    let detections = 0;
    for (const detection of scene.detections) {
      if (detections >= MAX_DETECTIONS) break;
      const h = markerUv(detection);
      if (h === null) continue;
      const at = DETECTIONS_AT + 4 * detections;
      set(at, h.slice(0, 3));
      set(at + 1, h.slice(3, 6));
      set(at + 2, h.slice(6, 9));
      set(at + 3, [detection.code, detection.age, detection.fade, detection.rejected ? 1 : 0]);
      detections++;
    }
    set(15, [detections, 0, 0, 0]);
    markers.forEach((view, k) => {
      const m = view.marker;
      set(17 + 2 * k, [m.center[0] * sx, m.center[1] * sy, m.size * s, (m.rotationDeg * Math.PI) / 180]);
      set(17 + 2 * k + 1, [view.state === "seen" ? 1 : view.state === "missing" ? 2 : 3, view.age, 0, 0]);
    });
    this.device.queue.writeBuffer(this.uniforms, 0, d);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup!);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
}
