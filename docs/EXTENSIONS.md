# Local layers and optional adapters

Ordinary Hyperframes HTML uses the built-in layout, timing and media pipeline. The features below are optional. None of the local examples in the first three sections requires the ZeroChrome repository.

## Local motion and artwork

Use the normal paused GSAP timeline for motion. `hfz render project -o out.mp4 --tailwind` compiles Tailwind 4.2.4 styles locally. The renderer also detects the Tailwind browser script on the entry page. It supports local theme variables and static classes whose properties the native layout engine understands. Use precompiled stylesheets for plugins or external Tailwind configuration.

Common `lottie.loadAnimation` and `new DotLottie` initialization patterns work with local JSON and dotLottie archives. The adapters implement deterministic seeking. Player UI and arbitrary runtime callbacks require a compatible external runtime.

The following custom elements are HF Zero additions. Place them inside the composition root and provide the referenced assets. Other renderers may leave these custom elements empty.

```html
<hf-layer data-kind="lottie" src="assets/title.lottie" data-loop="false"></hf-layer>
<hf-layer data-kind="rive" src="assets/motion.riv" data-animation="walk"></hf-layer>
<hf-layer data-kind="rive" src="assets/lock.riv"
          data-state-machine="State Machine 1"
          data-props='{"inputs":{"isOpen":true}}'></hf-layer>
<hf-layer data-kind="light-leak" src="assets/leak.json" style="mix-blend-mode:screen"></hf-layer>
<hf-layer data-kind="skia" src="assets/paint.json"></hf-layer>
<hf-captions src="assets/captions.vtt" data-mode="word"></hf-captions>
```

- Rive runs in a separate worker with bundled WASM, embedded assets and Canvas 2D. Choose a linear animation or a state machine with fixed inputs. Backward seeks reconstruct state. Interactive events and draws requiring WebGL2 are outside this adapter.
- A light-leak file can contain `{"duration":2,"seed":17,"hue":22,"intensity":0.8}`.
- Skia uses the optional CanvasKit dependency. Display lists support geometry, paths, clips, layers, gradients, strokes, filters and SkSL effects. Set `iTime`, `iResolution`, `iFrame` or custom uniforms. See [the actual test](../tests/skia.mjs).
- For local captions use SRT, VTT or timed JSON. `data-mode="tiktok"` groups tokens and highlights the active word. Local speech transcription needs an installed `whisper-cli` executable and compatible model.

## 3D and shaders

```html
<hf-layer data-kind="gltf" src="assets/product.glb" data-scene="assets/shot.json"
          style="width:800px;height:800px"></hf-layer>
```

A sample `shot.json` for a mesh with a material at index 0 follows.

```json
{
  "shading": "pbr",
  "camera": { "yaw_deg": 12, "orbit_deg_per_frame": 0.4, "pitch_deg": 8 },
  "materials": {
    "0": {
      "roughness": 0.56,
      "metallic": 0.15,
      "emissive": {
        "keyframes": [
          { "time": 0, "value": [0.03, 0, 0] },
          { "time": 1, "value": [0, 0.05, 0.06] }
        ]
      }
    }
  },
  "lights": [
    { "direction": [-0.5, -0.7, -1], "color": [1, 0.9, 0.8] },
    { "kind": "point", "position": [1, 1, 2], "color": [0.2, 0.5, 1] }
  ],
  "shadow": { "size": 512, "bias": 0.002 },
  "aa": true
}
```

For a video texture on the same material add `"textures":{"0":{"kind":"video","src":"signal.mp4","width":512,"height":512}}` to the sidecar. Paths are relative to the sidecar. Supported shading modes are `unlit`, `blinn-phong` and vertex-lit `pbr`. The local rasterizer draws triangles, clips the near and far planes, maintains a depth buffer and supports a directional shadow map. It does not implement the full Three.js material graph, compressed mesh extensions or browser-managed WebGL. For general Three.js projects use `--compat hyperframes`.

The GPU compositor supports a separate post-process shader per render. Use [grade.wgsl](../example/grade.wgsl) with Metal or Vulkan, or [grade.cl](../example/grade.cl) with OpenCL. Set `--hardware` to require a physical adapter. For example, from the checkout run `pnpm hfz render example -o graded.mp4 --backend metal --shader example/grade.wgsl --hardware`. The mesh layer itself runs on CPU in this version.

## Scene and media interchange

```sh
hfz project export-rscene export --fps 30
hfz ir registry
hfz ir validate export/scene.ir.json
hfz ir fix export/edited.json export/corrected.json
hfz project export-otio timeline.otio
hfz timeline.otio import-otio restored.html
```

RSCENE export keeps flat shapes and textures editable, deduplicates QOI sprites, writes the soundtrack if present, and bakes frames for unsupported effects. `--editable-text` opts in to geometric text approximation. A default export preserves text appearance through textures. Keep assets next to `main.rscene` and `scene.ir.json`.

The local reader handles the 12 flat directives listed by `hfz ir registry`. It validates media paths, timing and fields. Corrections are limited to unambiguous directive misspellings. Use `<hf-layer data-kind="scene-ir" src="export/scene.ir.json"></hf-layer>` or `data-kind="rscene"` with the text version. HF Zero imports file-backed audio. A complex external timeline tree or other directives need the upstream adapter.

Image decoding defaults to the host canvas for ordinary stills. GIF playback automatically uses the Rattle image reader if present. `--decoder rattle` requests the independent PNG, JPEG and GIF readers. Explicit decoder requests fail if unsupported. The optional libav helper accelerates repeated video seeks and stereo decoding. FFmpeg is the portable default if that helper cannot load.

## Separately licensed reference integration

Read the [pinned license](https://github.com/codejunkie99/zerochrome/blob/7314f7168bce61e7de83dfa598fbcb44548b20d1/LICENSE) before fetching the optional [ZeroChrome checkout](https://github.com/codejunkie99/zerochrome/tree/7314f7168bce61e7de83dfa598fbcb44548b20d1). It includes restrictions involving Anthropic and Claude. No upstream code or fixtures are distributed here.

For the full reference path use Linux x86-64 AVX2 with the Rattle setup, Python 3.11+, NumPy, Pillow, SciPy, FFmpeg, C build tools, DejaVu fonts, pkg-config, Python development headers and libav and font development packages. Use the source checkout.

```sh
pnpm install --frozen-lockfile
pnpm build:linux
pnpm extensions
pnpm extensions:modules
pnpm test:extensions
```

`pnpm extensions:fetch` only fetches the pinned source. `pnpm extensions:gpu` also builds the external wgpu module using Cargo. `pnpm extensions:tsx` is a separate opt-in for the original framework-specific TSX importer. It installs its own JS dependencies inside the ignored checkout. It is unrelated to the local `hfz html` command, which creates ordinary Hyperframes HTML.

Use `data-backend="upstream"` on a supported layer to compare the external implementation. `--decoder upstream` selects the external image decoder. `--upstream` selects the external Director or analysis tools where supported. These tools have their own verification and runtime limits. External RSCENE scripts, TSX files and models should only come from trusted sources.
