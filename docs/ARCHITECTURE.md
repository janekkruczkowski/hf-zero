# From Hyperframes HTML to an encoded frame

HF Zero has two interfaces. Authors and integrators work with an HTML project. The compositor consumes a small binary command protocol. Replaying that protocol does not require a DOM, browser, JS engine or network connection.

```mermaid
flowchart TD
  A["Hyperframes · index.html and local assets"] --> B{"Requested route"}
  B -->|native| C["Node or Bun · GSAP and scene clocks"]
  B -->|browser| D["Local Chrome capture"]
  B -->|hyperframes| E["Official Hyperframes CLI"]
  C --> F["CSS layout · text, vectors and texture cache"]
  F --> G["HFZ1 visual command stream"]
  D --> G
  G --> H["Rattle CPU, portable CPU, Wasm or GPU replay"]
  C --> I["Audio clips · 48 kHz stereo mixer"]
  H --> J["RGBA frames"]
  J --> K["FFmpeg encoder"]
  I --> K
  K --> L["Video or image files"]
  E --> L
```

## 1. Resolve the project

[registry.mjs](../src/registry.mjs) accepts a folder, an HTML file or an `hfz.json` manifest. The manifest can define an explicit default, folders, video and still entries, prop schemas, fixed metadata or fields derived from variables. A plain Hyperframes folder needs only `index.html` and its assets.

```json
{
  "default": "card",
  "compositions": [
    {
      "id": "card",
      "src": "index.html",
      "composition": "main",
      "defaultProps": { "title": "Welcome", "seconds": 4 },
      "duration": { "prop": "seconds" },
      "schema": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "seconds": { "type": "number", "minimum": 0.1 }
        }
      }
    }
  ]
}
```

Here the HTML root has `data-composition-id="main"`. A child with `data-var-text="title"` receives the title. The command `hfz render project -c card --variables '{"title":"Hello"}' -o hello.mp4` selects the entry. Keep mapped remote resources in the project. An optional `hfz.assets.json` maps each full URL to a local path.

[compat.mjs](../src/compat.mjs) visits HTML, local stylesheets, imports and sub-compositions without running project JavaScript. It reports a proposed renderer and locations for suspect features. Its findings are advisory. It can miss dynamically generated code and can warn on an inactive branch.

## 2. Establish the clock

[project.mjs](../src/project.mjs) creates a local document and JS context for each composition instance. GSAP is paused and the renderer seeks it explicitly. [timing.mjs](../src/timing.mjs) resolves absolute seconds and dependencies such as `data-start="intro - 0.25"`. The latter begins 250 ms before the end of `intro`. A clip is active on `[start, start + duration)`. A child composition gets its own local time. Track numbers are editing lanes. CSS stacking controls visual order.

The frame at index `i` samples `start + i / fps`. Fractional rates such as `30000/1001` are supported. Audio boundaries use cumulative sample indices at the timeline rate, which avoids rounding each frame's sample count independently. The renderer waits for script promises and explicit render barriers, and stops on a timeout, cancellation or script error. Keep callbacks deterministic, especially with multiple workers. A chunk may be evaluated without its previous frames.

## 3. Prepare only the draw data

Native preparation implements a CSS subset with PostCSS, LinkeDOM, Yoga, a Grid resolver and a canvas text and image path. It queues primitives, affine transforms and raster assets. Stable glyph textures, gradients, masks and images are reused. A video updates its existing texture when the next decoded sample is needed. The optional libav helper retains decoder state. A separate FFmpeg process is available if the dynamic libraries do not match.

Three companion programs handle specialized workloads. They are started only when needed.

| Target | Role | Input and output |
| --- | --- | --- |
| [hfz_mesh](../engine/mesh/src/mesh.rt) | Perspective interpolation, z-buffer, directional shadow map, bilinear texture sampling and optional 2×2 supersampling | Projected triangles, changing textures and materials to RGBA |
| [hfz_image](../engine/media/src/image.rt) | PNG including Adam7, sequential or progressive JPEG, palette and animated GIF | A length-prefixed image to pixels and frame timing |
| [hfz_dsp](../engine/analysis/src/dsp.rt) | Eight-lane spectral analysis, K-weighting and autocorrelation | Stereo blocks to peaks, power, onset strengths, band energy and tempo scores |

The host loads glTF, applies animation, skinning and morph targets, computes lighting at vertices, handles projection and clips geometry against the camera. The mesh executable filters and shades samples. For sound analysis the host supplies the FFT coefficients and computes gating, tempo and phase from the output. The source implementations for all four executables are Rattle `.rt` files.

## 4. Replay the commands

[compile.mjs](../src/compile.mjs) emits a little-endian `HFZ1` header containing width, height and frame count, followed by commands and inline texture data. [raster.rt](../engine/src/raster.rt) performs inverse mapping with signed 16.16 coordinates, antialiasing, compositing, group masks, temporal effects and filters. The destination uses premultiplied alpha internally. Transparent output converts back to straight RGBA.

An aligned, unscaled texture can use contiguous image rows and skip interpolation. During testing this change reduced replay time for a video and text workload while keeping the raw pixel digest identical. Moving or rotating a texture uses the general sampling path. CPU replay needs no GPU. The separate [GPU runner](../gpu/src/main.rs) implements the visual protocol through WGSL/wgpu or OpenCL. Readback and encoding can outweigh GPU savings on simple frames.

The main executable also handles the audio protocols `HFM1` and `HFA1`. [audio.rt](../engine/src/audio.rt) mixes signed stereo samples with gain, trim, fades, pan and optional limiting. Its time-stretch path uses waveform similarity overlap-add. FFmpeg handles source format conversion and the final encode.

## 5. Send frames to the encoder

On Linux and macOS, eligible sequential Node exports use a direct stream from the native compositor to FFmpeg. Node writes drawing commands and manages the audio feed. It passes the encoder pipe to the compositor, so it never needs to receive each RGBA frame in its JavaScript heap. The encoder reports progress on a separate descriptor. The job checks both child processes and the encoded frame count before reporting success.

This path requires an H.264 MP4, a native executable, no progress callback, no resume cache, no HLS and at most one worker. Wasm and Bun use buffered delivery. A buffered export reads pixel data back into the host and forwards it to the encoder. Set `HFZ_DIRECT_PIPE=0` to compare transports. Both routes use backpressure. In the [production project test](BENCHMARKS.md#one-production-project-two-renderers), identical GPU output files took 49.12 s with the host relay and 24.12 s with the direct pipe.

The ordinary path connects the instruction generator, renderer and encoder with backpressure. For H.264 this removes a browser screenshot and image file round trip for each frame. Use `--concurrency` to render chunks in separate processes. A cache hit with `--resume` still requires producing instructions to verify the input hash. Prepared programs containing video can be large. Network transfer and disk I/O often determine whether distributed rendering pays off.

With the compiled bundle on Linux x86-64 AVX2, this command replays the four-second visual demo without Node.

```sh
build/hfz-linux-x86_64 < build/rattle-demo.hfz | \
  ffmpeg -v error -n -f rawvideo -pix_fmt rgba -s 1280x720 -r 30 -i pipe:0 \
  -c:v libx264 -pix_fmt yuv420p replay.mp4
```

The HFZ1 file carries visual commands. Supply the original frame rate separately. Use `hfz render` on the HTML project to include its audio.

## Memory and verification boundaries

- Dimensions are limited to 8192 on each axis. A 3840 × 2160 RGBA surface takes 31.64 MiB. The CPU compositor accounts for reusable surfaces in 4 KiB units with a 512 MiB pool. Textures have an independent 256 MiB budget. Group nesting is limited to 32.
- These figures are per renderer. They exclude the JS heap, effects scratch space, source and audio buffers, companion programs, GPU storage, FFmpeg and extra workers. A 900-frame 1080 × 1920 raw cache holds about 6.95 GiB. Streaming avoids that cache.
- The mesh helper accepts up to 33,554,432 samples, 524,288 projected triangles and 256 MiB of textures. The image helper accepts up to 128 MiB of compressed input subject to additional decoded-size limits. Profile resource use on your own projects.
- The verified Linux build runs the Rattle theorem and verdict steps for four targets. That verdict covers obligations generated by the pinned toolchain and its assumptions. It does not certify the HTML runtime, external libraries, GPU drivers, Rust builds, or general output equivalence.
- [AnTT models](../proofs) separately exercise clocks, presentation, buffers, audio, layout and delivery. The checker admitted 550 declarations in 14 modules. This includes definitions and generated specializations. Counting declarations is not a proof that a renderer matches another implementation.
- Evaluate trusted projects only. Project scripts execute with host-supplied bindings. The [Node VM documentation](https://nodejs.org/api/vm.html) describes why a context alone cannot isolate hostile code. See the [Docker boundary](CLOUD.md) and [test results](BENCHMARKS.md).
