/** Stands in for `three/webgpu` (see vite.config.ts). Asking for the WebGPU renderer fails with a clear message; WebGL is the only renderer used. */
export class WebGPURenderer {
  constructor() {
    // Not translated: a message for the developer; the app only asks for the WebGL renderer.
    throw new Error("The WebGPU renderer is not part of this build. Use WebGL.");
  }
}
