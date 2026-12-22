# HF Zero and ZeroChrome

The target input is a Hyperframes HTML project. [ZeroChrome at 7314f716](https://github.com/codejunkie99/zerochrome/tree/7314f7168bce61e7de83dfa598fbcb44548b20d1) provides the feature baseline. The separate [Hyperframes report](HYPERFRAMES.md) covers the official CLI and tested templates.

This is a workflow comparison. A Core row identifies a working implementation of the listed task with the limits in its evidence column. Read those limits before migrating a project.

The 0.2 assessment grouped the work into 76 workflows. It left 26 partial, 5 open and 5 accessible only through upstream tooling. This table records a current path and a test or implementation for each one. The [symbol inventory](symbols.csv) separately indexes 1,697 named source declarations. Its module mappings are navigation aids. They make no claim of one-to-one API or pixel equivalence.

## Reading the evidence

Version 0.3 has 72 Core rows. The remaining four cover proof models, general browser semantics, emulated cloud infrastructure and release packaging. All 26 previous Partial rows have local implementations. Comparable tasks may expose different APIs, use different numerical methods or require different assets.

Core denotes an HF Zero feature, including dependencies such as FFmpeg, GSAP, Yoga and Skia. The 0.2 Extension and Upstream labels referred to a [separate licensed checkout](EXTENSIONS.md). Browser marks a split between native support and explicit compatibility. Models refers to independently checked specifications. Emulated means the SDK paths were tested locally. Packaged means the release files were built and inspected locally.

The experiment does not cover every DOM operation, user library, language binding or provider account. A clean test of a fixture cannot establish universal output equivalence. See [benchmarks](BENCHMARKS.md) and the [architecture](ARCHITECTURE.md).

## Engine and composition

| # | Workflow | 0.2 | 0.3 | Scope and evidence |
| --- | --- | --- | --- | --- |
| 1 | No-browser native replay | Core | Core | HFZ1 streams use stdin and stdout. Native replay requires neither a JS runtime nor Chromium. [check.py](../tests/check.py) |
| 2 | No-Node authoring path | Partial | Core | Bun evaluates HTML and GSAP with Node absent from PATH. The prepared visual stream can run with no JS host. [no-node.sh](../tests/no-node.sh) |
| 3 | Verified Rattle build | Core | Core | The verified Linux x86-64 build uses four Rattle targets for compositor and mix, triangle rasterization, image codecs and spectral analysis. The portable, GPU and Wasm targets have independent functional checks. [prebuilt.sh](../tools/prebuilt.sh) |
| 4 | AnTT proof count of reference | Open | Models | The HF models passed 550 declarations in 14 modules. The pinned upstream passed 502 in 9 projects in a separate run. Counts do not establish equivalent semantics. [prove.py](../tools/prove.py) |
| 5 | Memory arena | Partial | Core | A reusable pool in raster.rt charges 4 KiB units against 512 MiB for surfaces. Textures have a separate 256 MiB ceiling. The public interface is HFZ1. [stress.py](../tests/stress.py) |
| 6 | Scene props, metadata | Core | Core | Composition variables, data-var-text preserving child nodes, data-var-src, defaults, overrides, relative clip times and duration inference. [timing.mjs](../tests/timing.mjs) |
| 7 | Registry, folders, Still, schema | Partial | Core | hfz.json supports nested folders, Still entries, JSON Schema validation, defaults and dimensions or duration derived from props. [author.mjs](../tests/author.mjs) |
| 8 | TSX and JSX | Extension | Core | hfz html accepts JSX or TSX templates with local components and emits standalone Hyperframes HTML. The official CLI rendered the output. Importing an existing framework-specific composition uses the separate adapter. [jsx.mjs](../tests/jsx.mjs) |
| 9 | Tailwind utilities | Extension | Core | Offline Tailwind CSS 4.2.4 compiler, @theme, responsive and arbitrary values, and --tailwind. The native layout subset still applies. Use precompiled CSS for custom plugins. [vectors.mjs](../tests/vectors.mjs) |
| 10 | GSAP and custom frame evaluation | Core | Core | Paused GSAP timelines, callback state, nested mount clocks and window.onFrame. Stock starter templates are exercised. [official.mjs](../tests/official.mjs) |
| 11 | Asset barriers and cancellation | Partial | Core | Promise and timer barriers during setup and frames, explicit release and cancellation, timeout and AbortSignal. [author.mjs](../tests/author.mjs) |
| 12 | Scene IR validation, registry, fix-it | Extension | Core | hfz ir registry, validate and fix cover the flat interchange subset and unambiguous misspellings. External timeline trees and the full reference schema use the optional tool. [scene-codec.mjs](../src/scene-codec.mjs) |
| 13 | RSCENE import | Extension | Core | Independent round trip for 12 flat directives including editable shapes, QOI sprites, text and audio. Additional operations require data-backend="upstream". Glyphs and easing can differ. [bridge.mjs](../tests/bridge.mjs) |
| 14 | RSCENE export | Partial | Core | Editable primitives, optional vector text, deduplicated QOI sprites, soundtrack, RSCENE and IR files. Unsupported effects bake to frames. [bridge.mjs](../tests/bridge.mjs) |
| 15 | Environment isolation | Partial | Core | Project-local files and packaged input, non-root read-only disposable container and separate work tree for the official CLI. [service.mjs](../tests/service.mjs) |
| 16 | General DOM, arbitrary selectors | Open | Browser | Native selectors, mutations, canvas, CSS cascade, CSS keyframes and a Web Animations subset. Browser and official tiers handle other DOM operations on trusted projects. [browser.mjs](../tests/browser.mjs) |

## Geometry, graphics, layout and motion

| # | Workflow | 0.2 | 0.3 | Scope and evidence |
| --- | --- | --- | --- | --- |
| 17 | Fixed-point affine sampling | Core | Core | Signed 16.16 inverse mapping, pivot, rotation, scale and skew. Transparent and opaque export paths. [check.py](../tests/check.py) |
| 18 | Spring, easing, bezier, interpolation | Core | Core | Time-domain damped oscillator, including critical and overdamped cases. Curve inversion and piecewise interpolation with range policies. [motion.mjs](../tests/motion.mjs) |
| 19 | Deterministic random and 2D–4D noise | Core | Core | Reproducible seeded random and simplex fields in 2, 3 and 4 dimensions. Seeds are stable within HF Zero. [motion.mjs](../tests/motion.mjs) |
| 20 | Linear RGB, HSL, Oklch interpolation | Partial | Core | RGB, linear RGB, HSL, Oklab and Oklch interpolation through the color helpers. [author.mjs](../tests/author.mjs) |
| 21 | SVG paths, dash, tangent, morph, shapes | Core | Core | Length, position, tangent, bounds, cubic cut, dash, warp, morph, subpaths and 11 shape builders. Complex dynamic SVG can use the browser. [motion.mjs](../tests/motion.mjs) |
| 22 | Mixed scripts and font metrics | Partial | Core | Fontkit shaping and atlas pages, Canvas metrics, paragraph wrapping, local font faces and bundled aliases. System fallback differs by OS. [compat.mjs](../tests/compat.mjs) |
| 23 | CSS Grid | Partial | Core | Named lines and areas, spans, implicit rows, gaps, repeat, auto-fill and tracks. Browser-only features such as subgrid need a compatibility route. [author.mjs](../tests/author.mjs) |
| 24 | Flexbox | Partial | Core | Yoga with nested flex containers, grow, shrink, basis, alignment, wrap, gap, margin and intrinsic measurement. [author.mjs](../tests/author.mjs) |
| 25 | Gradients | Core | Core | Linear, radial and conic gradients, multi-position color stops, gradient text, background tiles, sizing, positioning and image fit. [paint.mjs](../tests/paint.mjs) |
| 26 | Shadows | Partial | Core | Stacked outer and inset shadows, spread, alpha, rounded corners and text shadow layers. [author.mjs](../tests/author.mjs) |
| 27 | Per-layer blend operations | Core | Core | 19 compositing operations, including nonseparable color and luminosity. [features.mjs](../tests/features.mjs) |
| 28 | Nested clipping and group opacity | Core | Core | Offscreen groups, alpha, rounded masks and nested clipping. Circle, ellipse, polygon, inset, SVG path and gradient mask layers. Depth limit of 32. [paint.mjs](../tests/paint.mjs) |
| 29 | Blur, backdrop blur, color filters | Core | Core | Two-pass Gaussian blur, backdrop capture and 4 by 5 color matrices on CPU and GPU. [gpu.mjs](../tests/gpu.mjs) |
| 30 | Antialiasing | Partial | Core | Analytic edge coverage and bilinear texture sampling with --nearest for point sampling. [gpu.mjs](../tests/gpu.mjs) |
| 31 | 8 transition presentations | Partial | Core | Fade, slide, wipe, iris, clock wipe, flip, cube and none. Flip and cube project both sides of the transition. [gpu.mjs](../tests/gpu.mjs) |
| 32 | Shutter blur | Core | Core | Box, tent and cosine exposure with up to 64 time samples. Rendering cost increases with samples. [features.mjs](../tests/features.mjs) |
| 33 | Trails and special scene effects | Partial | Core | Time-sampled trails with delay and decay, temporal blur and composited layers. Extra effect packs are optional. [author.mjs](../tests/author.mjs) |
| 34 | Light leaks | Extension | Core | Deterministic local animated light leaks with time, seed, hue, intensity and loop settings. [vectors.mjs](../tests/vectors.mjs) |
| 35 | Lottie | Extension | Core | Local vector player for JSON, .lottie archives, data-lottie-src and the common lottie.loadAnimation and DotLottie initialization patterns. Other player APIs need compatibility mode. [vectors.mjs](../tests/vectors.mjs) |
| 36 | Rive | Extension | Core | Local Rive artboards, linear animation and state machines with configured inputs in an isolated worker thread. Embedded assets and Canvas 2D drawing only. [vectors.mjs](../tests/vectors.mjs) |
| 37 | 3D glTF and GLB | Extension | Core | glTF and GLB triangle meshes with animation, transforms, textures, z-buffering, clipping and optional 2×2 supersampling. General Three.js applications still use the official renderer. [mesh.mjs](../tests/mesh.mjs) |
| 38 | Programmable 3D materials, video textures, shadow API | Upstream | Core | Animated materials, video texture, directional and point lighting, camera, directional shadow map, vertex PBR, Blinn-Phong or unlit. The HF3D rasterizer is written in Rattle. [mesh.rt](../engine/mesh/src/mesh.rt) |
| 39 | Skia display list and SkSL | Extension | Core | Display lists, paths, filters, clips, gradients, groups and compiled SkSL with runtime uniforms via the optional CanvasKit package. The reference bytecode VM is available separately. [skia.mjs](../tests/skia.mjs) |
| 40 | WGSL/Vulkan | Partial | Core | HFZ1 GPU replay via wgpu and WGSL, Vulkan on MoltenVK, Metal on Apple M1 and a separate OpenCL path. [gpu.mjs](../tests/gpu.mjs) |
| 41 | Custom Vulkan shaders and physical GPU validation | Open | Core | Custom WGSL and OpenCL shaders. Hardware checks on Apple M1 and NVIDIA L4. The L4 used OpenCL. [render.py](../tools/modal/render.py) |

## Media, audio and output

| # | Workflow | 0.2 | 0.3 | Scope and evidence |
| --- | --- | --- | --- | --- |
| 42 | PNG, JPEG, WebP, GIF and local images | Core | Core | Images, data URIs, local assets, inline SVG, animated GIF frames, CSS backgrounds and object-fit. [paint.mjs](../tests/paint.mjs) |
| 43 | Native Rattle PNG/JPEG/GIF decoders | Upstream | Core | Independent Rattle readers for PNG with Adam7, baseline and progressive JPEG including CMYK, and animated GIF. Set --decoder rattle. The differential suite includes 214 cases with Pillow and generated PNG oracles. [images.py](../tests/images.py) |
| 44 | Video input, trim, scaling | Core | Core | FFmpeg or persistent libav decoder, offsets, clip windows, object fit and texture updates. [check.py](../tests/check.py) |
| 45 | Reverse, looping, arbitrary seeks | Partial | Core | Negative playback rate, loops, random seeks and bounded reverse window. Includes the native bridge and subprocess path. [media.mjs](../tests/media.mjs) |
| 46 | Embedded video audio | Core | Core | Embedded audio on data-has-audio=true, mute handling and independent sound layers. [official.mjs](../tests/official.mjs) |
| 47 | Audio mix, trims, fades, limiter | Core | Core | Native HFM1 stereo mixing at 48 kHz, sample-aligned gain, trim, fade and peak limiting. [media.mjs](../tests/media.mjs) |
| 48 | Time stretch / WSOLA | Partial | Core | Rattle HFA1 time stretch with matched stereo phase. Pitch and length tested from 0.5x to 2x. [media.mjs](../tests/media.mjs) |
| 49 | FFT and audio reactive graphics | Core | Core | FFT spectrum, local mono input and a 128 MiB decoded-data limit for this helper. [features.mjs](../tests/features.mjs) |
| 50 | AVX2 BPM / LUFS analysis | Extension | Core | Eight-lane Rattle FFT and tempo autocorrelation, stereo K-weighting and gated LUFS. Compared with FFmpeg on four tones. Beat tests use synthetic click tracks from 60 to 190 BPM. [analysis.mjs](../tests/analysis.mjs) |
| 51 | VTT, SRT, timed words | Core | Core | SRT and VTT parsing, JSON sidecars, word timing and active word lookup. [captions.mjs](../tests/captions.mjs) |
| 52 | TikTok pagination | Upstream | Core | Paginate with maxWords and combineTokensWithinMilliseconds, show active tokens in HTML. [captions.mjs](../tests/captions.mjs) |
| 53 | Transcription | Partial | Core | Local whisper.cpp and model selection, transcript import, timestamp conversion and a real short inference run. [captions.mjs](../tests/captions.mjs) |
| 54 | Transparent video | Core | Core | Straight alpha in RGBA, decoded VP9 WebM and ProRes 4444. Also supports PNG sequences. [features.mjs](../tests/features.mjs) |
| 55 | MP4, GIF, MKV, other codecs | Core | Core | 17 tested video outputs, including 10-bit formats, HEVC and AV1, plus HLS VOD. 10-bit encoding alone does not implement HDR rendering. [codecs.mjs](../tests/codecs.mjs) |
| 56 | Sequences, stills and raw frames | Core | Core | PNG, JPEG, WebP, raw RGBA and numbered frames with progress callbacks and stitching. [commands.mjs](../tests/commands.mjs) |
| 57 | RF64 and native libav bridge | Upstream | Core | WAV and RF64 including ds64, 11 audio file formats, native libav video and audio. No multi-hour 4 GiB recording was needed for this header test. [media.mjs](../tests/media.mjs) |
| 58 | Frame ranges, fractional rates and scale | Core | Core | Half-open frame ranges, rational fps, --scale and aspect-checked resolution presets. Raster scaling differs from browser device pixel ratio. [profiles.mjs](../tests/profiles.mjs) |
| 59 | Multi-worker and resume | Core | Core | Parallel chunks, cache keys covering the renderer, shader and command stream. Damaged output triggers replay. [features.mjs](../tests/features.mjs) |
| 60 | Parallel HTML preparation | Core | Core | Independent JS worker processes compile ranges. Native renderers feed one ordered encoding stream. [sdk.mjs](../tests/sdk.mjs) |

## Tools and infrastructure

| # | Workflow | 0.2 | 0.3 | Scope and evidence |
| --- | --- | --- | --- | --- |
| 61 | CLI diagnostics | Partial | Core | Structured stderr, NDJSON progress, text diagnostics, file, line, column and mapped module errors. [exchange.mjs](../tests/exchange.mjs) |
| 62 | Bundler | Partial | Core | esbuild resolves static transitive modules. Observed local assets and explicitly listed files go into a hashed bundle. Unsampled dynamic branches require explicit dependencies. [exchange.mjs](../tests/exchange.mjs) |
| 63 | OpenTimelineIO | Partial | Core | External OTIO references, nested tracks, gaps and trims, tested against the official adapter. Complex NLE effects are outside this translator. [exchange.mjs](../tests/exchange.mjs) |
| 64 | WASM replay and scrubbing | Core | Core | Shared portable rasterizer, indexed texture revisions, non-sequential seeking and a bounded preview cache. CLI streaming handles audio too. [seek.mjs](../tests/seek.mjs) |
| 65 | WebCodecs and React | Partial | Core | WebCodecs H.264 and VP8, parsing, demux, React Player, Thumbnail and a custom element in Chromium. Overlapping React transitions also have separate tests. [web.mjs](../tests/web.mjs) |
| 66 | Studio preview and controls | Core | Core | Playback, seeking, composition picker, prop and layer inspector, guides, preview cache, HTML and MP4 downloads. [studio.mjs](../tests/studio.mjs) |
| 67 | Full Studio editor | Open | Core | Timeline drag and trim, undo and redo, WebSocket revision checks across tabs, source reload, waveform, queued export, cancel and retry. Local editor only. [studio.mjs](../tests/studio.mjs) |
| 68 | Node, Python, Rust | Partial | Core | Node, Python and Rust clients, callbacks and cancellation. C ABI, N-API, ctypes and PyO3 frame access have separate tests. [sdk.mjs](../tests/sdk.mjs) |
| 69 | MCP | Core | Core | 24 project-scoped MCP tools over stdio including rendering, audit, diff, timeline access and compatibility diagnostics. [system.mjs](../tests/system.mjs) |
| 70 | Director quality audit and diff | Extension | Core | Decoded-frame luma and audio audit, SSIM and PSNR, worst-frame heatmap, comparison sheets and native HTML checks. --upstream invokes the optional Director. [review.mjs](../tests/review.mjs) |
| 71 | Automatic visual repair | Partial | Core | Sampled text contrast, layout and timing assessment, proposed minimal HTML edits and score recheck before adoption. It does not rewrite arbitrary JS. [director.mjs](../tests/director.mjs) |
| 72 | Local job planning | Core | Core | Chunk planning with range checks and end-to-end local dispatch. [commands.mjs](../tests/commands.mjs) |
| 73 | Lambda and Cloud Run | Upstream | Emulated | HFZ1 worker, SDK clients, storage, chunk checksums and assembly, progress and cancellation. Local emulators for Lambda and Cloud Run including a packaged handler with a signed S3 mock. No live account deployment. [cloud.mjs](../tests/cloud.mjs) |
| 74 | OTLP, metrics, signed upload | Partial | Core | OTLP HTTP, CloudWatch EMF and SDK parameters, Prometheus, retrying signed webhooks and expiring upload and download links. [service.mjs](../tests/service.mjs) |
| 75 | Server-side sandbox | Partial | Core | Docker execution behind the HTTP queue. Checked seccomp, UID, capabilities, read-only root and loopback isolation. No independent security audit. [service.mjs](../tests/service.mjs) |
| 76 | Public packages | Open | Packaged | Installable JS CLI, Python wheel and source, Rust crate, source archive and local binary bundle. Publishing remains a separate owner action. [test-install.sh](../tools/test-install.sh) |

## Scope of the comparison

The reference project describes its own [tested scope and remaining gaps](https://github.com/codejunkie99/zerochrome/blob/7314f7168bce61e7de83dfa598fbcb44548b20d1/docs/P1_P3_VERIFIED_REPORT.md). This comparison does not reproduce a private reference soundtrack, adopt the reference’s performance claims or treat the platform-specific optional tools as verified HF Zero builds.
