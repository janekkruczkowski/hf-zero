# HF Zero · Render Hyperframes videos faster

**A 49-second video took 24 seconds to render. The same HTML took 56 seconds in Hyperframes.**

Keep your HTML, assets and GSAP timeline. HF Zero renders supported scenes directly on the CPU or GPU, skipping Chrome’s frame-by-frame capture. If you generate dozens of videos from the same template, those saved seconds add up.

[Get HF Zero](https://github.com/janekkruczkowski/hf-zero/releases) · [Run the demo](#render-a-project) · [Check compatibility](#predict-the-route-and-check-the-actual-export) · [Polski](docs/HYPERFRAMES.md)

| Same 1080 × 1920 project | Hyperframes | HF Zero | Speedup |
| --- | ---: | ---: | ---: |
| First 4 seconds | 14.24 s | **5.83 s** | 2.44× |
| Full 1,480 frames | 56.03 s | **24.12 s** | 2.32× |

That’s **31.91 seconds saved per full export**. At the same rate, 100 sequential exports would finish about 53 minutes sooner.

We timed three runs per renderer on one NVIDIA L4 with Hyperframes 0.10.57 and a pre-release build of HF Zero. Both encoded H.264 on CPU. Your results depend on the scene. The original renders differed around text. A separate [font comparison](docs/TYPOGRAPHY.md) improved mean SSIM from 0.9734 to 0.9917. [See the timings](docs/BENCHMARKS.md) or [run your own benchmark](#run-a-local-benchmark).

Free for personal use, internal business use and finished client videos. Paid customer-facing rendering services need a [separate license](docs/LICENSING.md).

## Windows x64

[Download HF Zero for Windows x64](https://github.com/janekkruczkowski/hf-zero/releases/latest/download/hf-zero-windows-x64.zip). The ZIP includes four native CPU executables. You can skip the Rust compiler. Install Node.js 24, pnpm and FFmpeg with ffprobe, libx264 and AAC on PATH. Extract the ZIP, open PowerShell in the folder containing package.json and run

```powershell
pnpm install --frozen-lockfile
pnpm hfz doctor
pnpm hfz render example -o example.mp4 --fps 30
```

The Windows package uses the portable CPU backend. GPU helpers ship for Linux x64 and Apple Silicon.

## Render a project

Install Git, Node.js 22.22+ or 24, pnpm, stable Rust and FFmpeg with `ffprobe`, libx264 and AAC on your PATH. The following commands build the portable CPU renderer and export a four-second demo. For the Rattle build on Linux x86-64 AVX2, see [build options](#use-the-source-checkout).

```sh
git clone https://github.com/janekkruczkowski/hf-zero.git
cd hf-zero
pnpm install --frozen-lockfile
pnpm build:portable
pnpm hfz doctor
pnpm hfz render example -o example.mp4 --fps 30
```

For your own project, replace `example` with the folder containing your `index.html`. Run `pnpm hfz compat ./project` to check the recommended route. Choose an unused output path.

To try Studio with a fresh project, run these commands from the same checkout.

```sh
pnpm hfz init my-first-video
pnpm hfz preview my-first-video
```

Open the loopback URL printed by Studio. Use the timeline to move or trim clips, inspect variables and layers, play the composition, and export HTML or MP4. The original source is preserved. Stop the server with Ctrl+C.

```sh
pnpm hfz snapshot my-first-video --at 0,1.5,3 --no-end -o shots
pnpm hfz render my-first-video -o demo.mp4 -f 30 --crf 17
pnpm hfz measure demo.mp4
```

## What runs a Hyperframes project?

Say your HTML moves a caption to the right over one second. At 30 fps, frame 15 is half a second into the animation. **JavaScript and GSAP** compute its state at that instant. With linear easing, a move from 0 to 200 px has reached 100 px. The host resolves styles, measures text, prepares assets and emits drawing commands. **Rattle** on supported Linux CPUs or the selected **GPU backend** places and blends the pixels. **FFmpeg** encodes the frames and audio. Seeking the timeline, drawing the pixels and encoding the file are distinct jobs.

```mermaid
flowchart LR
    A["index.html + assets"] --> B{"Compatibility route"}
    B -->|native| C["JS + GSAP • layout and time"]
    C --> D["HFZ1 drawing commands"]
    D --> E["Rattle CPU / GPU / portable"]
    B -->|browser| F["Chrome • DOM, layout and paint"]
    F -->|captured frames| E
    E --> G["FFmpeg + audio"]
    G --> H["Movie"]
    B -->|hyperframes| I["Official Hyperframes CLI"]
    I --> H
```

The native route uses Node.js or Bun for HTML. Both native and local browser capture resolve recognized GSAP filenames to the installed GSAP package (3.13.0 in this release), even if the page names another version. Test plugin-dependent projects with the official renderer. A prepared HFZ1 visual stream can run without that host. Simple text, images and gradients can be reused across frames. The native host implements a subset of browser layout. Its results can differ in font selection, line breaks, corners, masks and subpixel rounding.

**JavaScript and Three.js serve different roles.** A GSAP tween that animates opacity or position runs in the native host. A page calling `new THREE.WebGLRenderer()` expects a browser graphics context, shader programs and the library's own scene logic. The official route supplies that environment. A local `.glb` via the [HF Zero mesh layer](docs/EXTENSIONS.md) can render with the built-in 3D pipeline. Picking OpenCL or Metal only selects a compositor. It does not supply the WebGL API to the page.

### Match the reference renderer's text

On Linux with Liberation Sans installed, the native host targets the font choices observed in Hyperframes 0.10.57 on Debian. It selects the available upright weights (400, 700 and 900) for the bundled Inter, Montserrat, Outfit and Roboto families. A request for 800 therefore selects 900. Latin Extended-A letters missing from the primary face use system fallback before shaping. The host retains fractional flex sizes and uses the font's ascent when positioning lines. Project-defined font faces still take precedence.

Set `HFZ_FONT_PROFILE=linux` to preview these choices on a Mac with Arial. `HFZ_FONT_PROFILE=extended` restores the previous range of weights and subsets. The default `auto` keeps the extended profile on macOS and on Linux machines without Liberation Sans. Set the variable before starting the process. The setting affects native rendering only.

```sh
HFZ_FONT_PROFILE=linux pnpm hfz render ./project -o linux-preview.mp4 --fps 30
```

[Typography measurements](docs/TYPOGRAPHY.md) compare both settings on all 1,480 frames. The typography update was evaluated separately. For exact browser typography, use `--compat hyperframes` with the same fonts, OS and browser as your reference.

### Predict the route and check the actual export

```sh
pnpm hfz compat ./project
pnpm hfz render ./project -o native.mp4 --compat native --json
pnpm hfz render ./project -o automatic.mp4 --compat auto --json
```

`hfz compat` reads the entry page, local styles, static imports and nested compositions. It reports a recommended `route` plus `findings` with the file, line, code and reason. It does not execute the page. A dynamic script can still fail at render time. Check the returned `backend` on the actual export and inspect representative frames.

| Route | Typical trigger | Who draws the page? |
| --- | --- | --- |
| `native` (default) | Local HTML, text, paused GSAP, supported CSS, media and Canvas 2D | HF Zero prepares the scene and replays its drawing commands. No browser is started. |
| `browser` | A CSS pseudo-element, an SVG filter, a browser layout API such as `ResizeObserver` | Local Chrome handles the DOM and paint. HF Zero takes the captured frames through replay and encoding. Set `CHROME` or `--chrome` if needed. |
| `hyperframes` | Page-managed WebGL or Three.js, a framework-specific clock, a remote resource, or browser-only paint inside nested compositions | The installed Hyperframes CLI renders a temporary project copy. Its browser, asset loader and encoder handle the job. |
| `error` | Missing assets, invalid timing references or incompatible custom layers | The automatic route stops and reports the affected files. Fix them or split the composition explicitly. |

**The choice applies to the whole export.** With `--compat auto`, a single Three.js intro can route a complete movie through Hyperframes. There is no per-layer switch, mid-render retry or hidden browser installation. Default `native` asks the local engine to try the project directly. `--compat browser` and `--compat hyperframes` force the named path. For example, `--compat native --backend opencl --hardware` requires a working physical OpenCL device and cannot silently turn into a Chrome run.

For a mostly native project, pre-rendering an incompatible intro as a separate video can be useful. Include the cost of making that clip in any speed comparison and re-render it if its inputs change. The external CLI can use the network. To install it explicitly, use `pnpm add -D hyperframes@0.10.57` and `pnpm exec hyperframes browser ensure`. Set `HYPERFRAMES` to a specific executable when multiple versions are installed. See the [Hyperframes comparison](docs/HYPERFRAMES.md).

## Use the source checkout

The Git checkout and GitHub source archives omit compiled binaries. Install dependencies at the repository root and choose one CPU build below.

```sh
pnpm install --frozen-lockfile
# Linux x86-64 AVX2, with Bazelisk as bazel, Git, curl and system build tools
pnpm build:linux
# Or use a stable Rust toolchain on another machine
pnpm build:portable
```

```sh
pnpm hfz doctor
pnpm hfz render example -o example.mp4
pnpm hfz preview example
pnpm test
```

Linux uses the pinned [Rattle compiler](https://github.com/rattle-tools/rattle-toolchain/releases/tag/v0.2.0). The build verifies its archive digest, checks all four Bazel targets and stages the executables. The [Rattle sources](engine/src/main.rt) use [Rattle’s Rust dialect](https://github.com/anthropics/rattle/blob/main/rattle/tests/dialect/README.md). A source bootstrap is available with `bash tools/bootstrap.sh`. The Apple Silicon release uses the optimized portable build of the same algorithms. The experimental Apple Rattle port remains an opt-in developer build. Portable and Wasm builds have functional tests and no Rattle proof verdict.

| Platform | Binary bundle | Additional choices |
| --- | --- | --- |
| Linux x86-64 with AVX2 | Rattle CPU | OpenCL or Vulkan with compatible drivers |
| macOS Apple Silicon | Optimized portable CPU | Metal, OpenCL or Vulkan via MoltenVK |
| Other Node platforms | WebAssembly fallback wherever the native JS dependencies are available | Build a local portable executable with stable Rust. Check the [current platform tests](https://github.com/janekkruczkowski/hf-zero/actions/workflows/test.yml). |

Use `--backend wasm` to choose portable replay, or `HFZ_ENGINE` to override the CPU executable. Build Wasm with `rustup target add wasm32-unknown-unknown` and `pnpm build:wasm`. Bun can execute `bun src/cli.mjs render example -o output.mp4` with the dependencies already installed. Prepared HFZ1 visuals can also run without any JavaScript runtime.

## Common workflows

These examples use the installed `hfz` command. Prefix it with `pnpm exec` for a project installation or use `pnpm hfz` in the checkout.

```sh
hfz info project
hfz timeline project
hfz compositions project
hfz inspect project
hfz render project -o clip.mp4 --start 0.5 --end 3 --fps 30000/1001
hfz render project -o delivery.mov --prores-profile 4444
hfz render project -o frames --format png-sequence
hfz render project -o vod --format hls --hls-segment-seconds 2
hfz render project -o batch --batch rows.json --batch-concurrency 2
hfz render project -o resumed.mp4 --concurrency 2 --chunk-size 20 --resume .cache/frames
hfz render project -o exposure.mp4 --shutter-angle 180 --samples 4 --filter tent
hfz project audio mix.wav
hfz audio mix.wav
hfz beats mix.wav -o beats.json
hfz project compile scene.hfz --fps 30
hfz project export-otio timeline.otio
hfz project bundle portable-project
hfz mcp project
```

For GPU replay with a compatible device, first run `hfz gpu-info --backend metal --hardware` on Apple Silicon or `hfz gpu-info --backend opencl --hardware` on NVIDIA. Then use the same flags on `hfz render`. `--hardware` rejects software adapters. GPU replay and video encoding are separate choices. An optional GPU is not always faster.

Batch input is a JSON array of variable objects. Supply a single object through `--variables` or `--variables-file`. Use `--progress` for structured progress, `--json` for machine-readable results and `--diagnostics text` for human-readable errors. The default path streams frames. Parallelism and resumable rendering can store width × height × 4 bytes per frame on disk.

## When is it faster?

Export time includes startup, work repeated for each frame and finalization. A fixed browser launch cost matters more on a short animation. On a longer film the sustained frame rate matters more. Frame preparation, rendering and encoding overlap, so the slowest stage can limit the whole pipeline. A long video with simple layers can still be fast. A short sequence of full-screen blurs can be expensive.

A single 1080 × 1920 RGBA frame occupies 8,294,400 bytes. A 1,480-frame export moves **12.28 GB** of raw pixel data between the compositor and encoder. A GPU path also has to read pixels back. Multiple transparent groups and masks add extra full-frame passes. Encoding time, repeated media decoding and JS layout can dominate even if GPU computation is fast. HF Zero's OpenCL path uses CPU H.264 encoding by default. Some official Hyperframes versions can run multiple Chrome workers in parallel.

### What changed on a real project

The same source used JavaScript to create chat bubbles and measure them after fonts loaded. GSAP animated the conversation over a moving, blurred photo. HF Zero measures the messages after fonts load and reuses the rendered text and background as they move. The project took the native route throughout.

| Segment at 30 fps | Hyperframes | HF Zero GPU via Node | HF Zero GPU direct | Ratio vs Hyperframes |
| --- | ---: | ---: | ---: | ---: |
| First 4 s | 14.24 s | 6.69 s | 5.83 s | 2.44× |
| Full 49.33 s | 56.03 s | 49.12 s | 24.12 s | 2.32× |

The middle column isolates the cost of routing raw frames through Node. Connecting the compositor directly to FFmpeg saved **25.00 s** on the full export. All six full HF Zero GPU outputs had the same SHA-256. JavaScript still drives the page in both cases. The results describe one project. Its first four seconds also contain less text than the later scenes.

The direct path is automatic for sequential H.264 MP4 exports using Node on Linux or macOS with a native executable. Progress callbacks, resumable jobs, parallel workers, HLS and Wasm use the buffered path. Check `transfer` in the render JSON. To run the control, use `HFZ_DIRECT_PIPE=0`. To require the GPU configuration used here, run the following command on a compatible machine.

```sh
pnpm hfz render ./project -o gpu.mp4 --fps 30 --crf 16 --compat native --backend opencl --hardware --json
```

### Run a local benchmark

From a checkout with development dependencies, Python 3.10+, FFmpeg and a working HF Zero backend, try the included four-second animation. The first command installs the browser used by the official CLI. The comparison runs locally with the Hyperframes version installed in your checkout.

```sh
pnpm exec hyperframes browser ensure
pnpm benchmark:share
# Optional 30-second clip with local test video, four audio cues and a GPU control
pnpm benchmark:share --scene portrait --gpu metal
```

For the GPU option, choose `metal`, `opencl` or `vulkan` as supported on your machine. The tool records three timings per renderer, checks the output, and writes a Markdown table with mean and worst-frame SSIM to `build/benchmark-*.md`. It only uses the bundled fixtures. It never submits a result. To help other users, review the table and paste it into a **Share a local benchmark** issue with your hardware model. Slow cases and mismatches are particularly useful.

### Check your own material

```sh
pnpm hfz render ./project -o reference.mp4 --compat hyperframes --fps 30 --crf 16
pnpm hfz render ./project -o candidate.mp4 --compat native --fps 30 --crf 16
pnpm hfz diff reference.mp4 candidate.mp4 differences.png
```

For timing the official CLI, call `hyperframes render` directly to avoid staging overhead. Use the same input tree, resolution, fps, quality target and hardware. Time each renderer from command launch until it closes the output. Compare the same segment at multiple durations. A speed ratio measured on different projects cannot isolate duration. In a checkout, the [per-frame tool](tools/benchmarks/frames.py) rejects mismatched timestamps and exports SSIM, PSNR, VMAF and luminance differences for every frame. FFmpeg needs the relevant filters.

```sh
python3 tools/benchmarks/frames.py reference.mp4 candidate.mp4 frame-report
```

An identical SSIM score can hide very different errors. Inspect the worst frames, especially around fast text, fades and cuts. For a controlled cloud run with your own trusted assets, use the [Modal instructions](docs/BENCHMARKS.md#compare-your-project-on-modal).

## Author and integrate

Start with [example/index.html](example/index.html). The composition root declares `data-composition-id`, `data-width`, `data-height` and `data-duration`. Register a paused timeline in `window.__timelines[id]`. Local variables, nested compositions, relative clip timing, CSS animations and media are supported. The native path resolves known GSAP references locally. Map any other remote assets to local files in `hfz.assets.json` or opt into the official renderer. The internal pixel format is RGBA8. Native HDR mastering and arbitrary browser APIs are outside its scope.

- [SDK and player](docs/SDK.md) covers JavaScript, Python, Rust, React, WebCodecs, Wasm and MCP.
- [Layers and formats](docs/EXTENSIONS.md) covers Lottie, Rive, 3D meshes, display lists, shaders, external adapters and interchange.
- [Local queues and cloud workers](docs/CLOUD.md) covers Docker, provider emulation, deployment inputs and security boundaries.
- [Feature matrix](docs/PARITY.md) compares 76 workflows with the reference project. The [symbol inventory](docs/symbols.csv) maps reference declarations to code and tests.

## Test and package

Use Python 3.10+ for test orchestration. `pnpm test` runs the default local profile. `pnpm test:hyperframes` uses installed official starter templates. `HFZ_STOCK=1 pnpm test:hyperframes` also renders reference frames through Chrome. The full developer profile needs the additional tools described in [testing](docs/BENCHMARKS.md). Cloud tests use local emulators unless explicitly invoked against a provider.

`pnpm package:sdks` builds local JS, Python and Rust archives. `bash tools/test-install.sh` installs the packages in a clean temporary directory. `bash tools/source.sh` assembles the source archive. `pnpm package:local` assembles the tested multi-platform bundle from the staged artifacts. Use `bash tools/test-release.sh` to check the two ZIPs in clean temporary directories, including a portable source build. These are local commands. They do not publish a release.

## Trust and licensing

Only evaluate trusted local HTML, templates, scripts and binary streams. The JavaScript VM runs project code with host bindings. Use the [isolated Docker worker](docs/CLOUD.md) for stronger separation and review its limits before production use.

The [HF Zero Community License 1.0](LICENSE) allows personal use, work inside a company and the sale of finished videos. A monetized service giving customers control over rendering requires a separate paid license. Read the [examples](docs/LICENSING.md) and [third-party terms](THIRD_PARTY.md). The project is source-available. For commercial service inquiries, contact the repository maintainer privately with your product name and estimated monthly output.

## Credits

Thanks to [HeyGen and the Hyperframes contributors](https://github.com/heygen-com/hyperframes) for the HTML video format and tools, and to [codejunkie99](https://github.com/codejunkie99) for [ZeroChrome](https://github.com/codejunkie99/zerochrome), whose work on browser-free rendering for Remotion inspired this project.

HF Zero is independently implemented. Optional integrations and build dependencies retain their [own terms](THIRD_PARTY.md).
