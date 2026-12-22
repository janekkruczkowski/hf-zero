# HF Zero benchmarks

The 0.3.x identifiers below refer to internal builds used before the first public release, v0.1.0. They are retained for reproducibility.

## One production project, two renderers

A 1080 × 1920 chat animation builds its HTML messages at runtime, measures their heights, scrolls the conversation through a mask, zooms a blurred background and plays a music track. We ran its unmodified project through the official Hyperframes 0.10.57 CLI and HF Zero 0.3.1 on the **same Linux worker**. The private HTML, video, text, photo and music are excluded from this repository. The [run summary](field-benchmark.json) and [all 1,480 per-frame scores](field-frames.csv) contain the numerical results.

| Whole movie | Trial 1 | Trial 2 | Trial 3 | Median | Estimated compute |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hyperframes | 56.81 s | 55.33 s | 56.03 s | 56.03 s | $0.01940 |
| HF Zero GPU, through Node | 49.12 s | 47.29 s | 50.71 s | 49.12 s | $0.01701 |
| HF Zero GPU, direct to FFmpeg | 24.12 s | 24.11 s | 25.02 s | 24.12 s | $0.00835 |

The median fell by **31.91 seconds (56.95%)**, a **2.32×** ratio. At 1,000 similar exports the compute estimates are $19.40 and $8.35. This is one project, one worker and three trials per variant. No quality equivalence or general speed guarantee follows from it.

### What the clock includes

- The isolated Modal container had an NVIDIA L4, eight CPU cores and 16 GiB RAM. CPU and memory requests and limits were equal. Node was v22.23.5 and FFmpeg was 5.1.9. Each export used a new CLI process. The worker and filesystem cache could stay warm. We rotated the order and restored the same five SHA-256-checked input files for each trial.
- Each clock runs from process launch through a closed MP4. Provisioning, installation, staging, probing, downloading and subsequent analysis are separate. Both outputs used 30 fps, H.264 CRF 16, 8-bit YUV 4:2:0, BT.709, CPU video encoding and AAC. Equal CRF does not ensure the same encoder settings or file size. The first files were 7.14 and 4.85 MB.
- The Hyperframes invocation used `--workers auto` and automatic browser GPU selection. Chrome's actual driver was not recorded. HF Zero was forced to `--compat native --backend opencl --hardware` and reported physical L4 OpenCL. There was no browser fallback. OpenCL composited the scene. We did not test NVENC.
- The HTML refers to GSAP 3.14.2. HF Zero's native host resolves recognized GSAP scripts to its pinned 3.13.0 package. A separate local comparison on Apple Silicon using both versions produced identical drawing command streams for this project. The renderers still use different layout, font and paint implementations.
- The measured build enabled the direct connection with `HFZ_DIRECT_PIPE=1`. The release enables it by default for eligible jobs. The control explicitly used `HFZ_DIRECT_PIPE=0`. The source fingerprint in the JSON identifies the measured build before the default, nested-project routing and early decoder shutdown updates. The measured scene had a still background and no video decoder. The Linux compositor digests match the release.
- The account's rate snapshot was $0.74000 per L4-hour, $0.04730 per core-hour and $0.00800 per GiB-hour, totaling $1.24640/hour. We multiplied the median seconds by that rate and divided by 3,600. Setup, data transfer, trials, diagnostics, licensing and credits are outside each estimate. Use your own [Modal rates](https://modal.com/pricing), [resource settings](https://modal.com/docs/guide/resources) and [billing report](https://modal.com/docs/guide/billing) for actual charges.

### Does the advantage shrink on a longer movie?

On the first four seconds of the same source, medians were 14.24 s for Hyperframes, 6.69 s for buffered HF Zero and 5.83 s for direct HF Zero. The direct ratio fell from 2.44× to 2.32× on the whole film. The prefix contains fewer messages, so duration and content both vary. Earlier tests comparing a simple 720p animation and a portrait clip with video decoding changed even more variables.

The same frame costs 8,294,400 bytes in raw RGBA. Across 1,480 frames, 12,275,712,000 bytes flow to the encoder. Giving the compositor a direct connection to FFmpeg saved **25.00 s** relative to the buffered GPU control. Every full-length MP4 from both HF Zero GPU variants had the same digest. This isolates a transport change on one workload. The time saved includes the effects of scheduling and backpressure. It does not measure a pure memory copy.

In separate probes, preparing and saving 89.53 MB of drawing commands took 19.69 s, replaying prepared commands on the GPU with output discarded took 8.30 s, and preparing plus replaying through the buffered host without encoding took 40.87 s. Those probes have different I/O and overlapping operations. **Do not add those durations.** On a different project, decoding source video, layout, compositing or encoding can dominate.

### Where the images differ

We chose the **first full export of each engine** before scoring. The three Hyperframes MP4 hashes differ. The image measurements describe this pair only. FFprobe confirmed identical presentation timestamps for frames 0 through 1,479. Source duration was 49.3192 s. Rounding up to complete frames gives a 49.3333 s video stream.

| Measure | Whole movie | Worst frame |
| --- | ---: | --- |
| SSIM | 0.973422 mean | 0.948953 at #941, 31.367 s |
| VMAF v0.6.1 | 51.72 mean | 28.85 at #1302, 43.400 s |
| PSNR | 27.10 dB from pooled MSE | See per-frame CSV |
| Absolute luma difference | 2.140 levels on average | 3.617 at #941 |
| Pixels with absolute luma difference ≥ 16 | 2.001% | 3.797% at #941 |

At frame 941 the position of letters differs inside the bubbles. Frame 1302 shows different stroke weights on the closing title. Only one frame scored below 0.95 SSIM, yet the VMAF result and the visible differences warrant review. SSIM does not give the percentage of identical pixels. VMAF is a model score, not a judgment of whether a title remains readable.

We separately checked 3,068,928,000 luma pairs. Of 61,414,770 pixels differing by at least 16 levels, 98.44% fell in a band covering 7.76% of the reference. The band marks both sides of horizontal or vertical steps of at least 30 luma levels and expands them by two pixels in each direction. This locates differences around edges without assigning them all to fonts.

Both AAC tracks were decoded to 16 kHz mono. The common portion had a normalized correlation of 0.99988. The five four-second test windows showed 0 ms lag, and the decoded HF Zero audio ended 11 ms earlier. This check covers timing and waveform similarity on the tested music.

## Compare your project on Modal

The public test harness accepts a trusted local Hyperframes project. Start in the checkout with the Linux x86-64 Rattle executables (main, image, DSP and mesh), the Linux GPU binary and a configured Modal CLI. A full binary archive contains those targets. For a source build, run `pnpm build:linux` and `pnpm build:gpu` on Linux first. Make sure the project has all required assets locally. The benchmark worker blocks outbound connections. The official renderer may need local copies of scripts normally loaded from a CDN.

1. Run `pnpm hfz compat ./project` locally. This experiment requires the native route. Check the input list and keep private measurements under the ignored `build/` directory.
2. The following **billable** command sends only the named project files in addition to the test harness and runtime. Change the comma-separated list to match your own project. Use a new output directory. The cap limits work time in the worker and does not guarantee a maximum invoice.
3. Download the account rates and run the measurements on the returned files. A suitable local FFmpeg needs the `ssim`, `psnr` and `libvmaf` filters. Python with NumPy is needed for audio and edge analysis. The rate file and raw results may contain account or project details.

```sh
mkdir -p build
modal billing rates --json > build/rates.json
modal run -m tools.modal.compare_project --project ./project --output build/ab \
  --files index.html,hyperframes.json,assets/vendor/gsap.min.js,assets/music.wav,assets/tlo.jpg \
  --fps 30 --crf 16 --repeats 3 --prefix 4 --buffered --budget-seconds 1000

python3 tools/benchmarks/frames.py build/ab/stock.mp4 build/ab/gpu.mp4 build/scores --audio
python3 tools/benchmarks/edges.py build/ab/stock.mp4 build/ab/gpu.mp4 build/scores
python3 tools/benchmarks/report.py --run build/ab --metrics build/scores --rates build/rates.json \
  --output build/comparison.html --summary build/summary.json
```

Open `build/comparison.html` in a browser with H.264 support. This **private offline report embeds both MP4s**. It supports stepping, zooming, RGB difference view, metric plots, elapsed time and cost estimates. The generated JSON omits the media but contains machine information and output fingerprints. Review it before sharing.

Omit `--audio` for silent videos or skip `edges.py` to avoid NumPy. Use `--no-vmaf` if your FFmpeg has no libvmaf. Omit `--buffered` for the basic two-way comparison. Adding `--cpu` also measures the Rattle CPU route on the same rented GPU worker. Check the actual number of complete repetitions in `run.json`, since a time limit can truncate a series. A `--probe` run only checks the environment and routing and still rents the worker.

## Historical synthetic exports with HF Zero 0.3.0

The [archived measurements](measurements.json) identify the synthetic test version separately from current release validation. The [interactive examples](porownanie.html) show these older scenes, with a Polish summary and frame comparisons. Download the HTML file and open it locally to use its controls.

Each set used an isolated Linux worker on Modal with an NVIDIA L4, 8 requested CPU cores and 16 GiB RAM. Each renderer ran as a fresh process three times, rotating execution order. Timings cover startup, project evaluation, rendering and H.264 MP4 encoding at 30 fps and CRF 17. Worker provisioning, dependency installation and generation of test assets are excluded. HF Zero used Rattle CPU or OpenCL for pixel composition. Encoding used the CPU. These timings do not measure NVENC.

| Official CLI | Synthetic project | Hyperframes | Rattle CPU | OpenCL | CPU ratio | OpenCL ratio | SSIM CPU / GPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.10.57 | Portrait 30 s | 27.205 s | 21.576 s | 21.871 s | 1.26× | 1.24× | 0.984668 / 0.984668 |
| 0.10.57 | Motion 4 s | 8.311 s | 2.859 s | 2.723 s | 2.91× | 3.05× | 0.995607 / 0.995605 |
| 0.9.21 | Portrait 30 s | 37.011 s | 22.066 s | 22.754 s | 1.68× | 1.63× | 0.984619 / 0.984619 |
| 0.9.21 | Motion 4 s | 8.404 s | 2.915 s | 2.612 s | 2.88× | 3.22× | 0.995542 / 0.995540 |

Each ratio divides the official median by the HF Zero median. A ratio of 1.26× means about 21% less elapsed time. The 0.10.57 command allowed **automatic** browser GPU selection. The actual driver selected by Chrome was not recorded. The 0.9.21 command explicitly requested software browser rendering with `--no-browser-gpu`. Both used `--workers auto`. These different settings and separate workers prevent attributing the change in timings solely to the official CLI version. The exact render commands are in [baseline.py](../tools/baseline.py).

The short fixture exercises a 1280 × 720 GSAP composition with a rotating shape and text over 120 frames. The 1080 × 1920 portrait fixture has 900 frames, a scaled 320 × 180 test video, animated typography and graphics, and a 48 kHz soundtrack. FFprobe checked stream types, counts, dimensions and rate. Four audio markers at 0.5, 10.5, 20.5 and 29.5 seconds were found at the expected times in every measured engine. This tests the timing of the markers, not general music or speech fidelity.

The reported SSIM and PSNR compare decoded videos from the last repetition. SSIM closer to 1 indicates greater structural similarity. Fonts, rasterization, subpixel sampling and encoder choices can change the result. SSIM is not a percentage of matching pixels. A 3× result on a simple four-second animation should not be extrapolated to a long, media-heavy project. The CPU won both portrait tests.

## Official templates with HF Zero 0.3.1

The [template test](../tests/official.mjs) loads the actual installed `blank`, `from-file` and `warm-grain` templates, replaces documented media placeholders with synthetic audio and video, and renders the same timestamps through both paths. There are six 1920 × 1080 samples per version. See [the individual frames and SSIM values](HYPERFRAMES.md). A 12-frame MP4 and AAC path was also checked. The older paper texture was mapped to a pinned local copy. Without it, the portable test substitutes a deterministic pattern. The newer version includes its SVG texture in the page.

The [clean installation test](../tools/test-install.sh) also runs the packaged CLI from a separate folder. If `node_modules/hyperframes` exists, it copies only the input templates to this folder. Set `HFZ_HF_ROOT` to another installed Hyperframes package to test a different version. The test checks all 300 frames of the ten-second blank project by stream count, a 30-frame H.264 export with AAC from the video template, and a pixel comparison between native and WebAssembly replay for one selected frame.

The historical interactive report's visual slider uses a separate pair of local files. It compares 120 short-fixture frames at mean SSIM 0.996466 and 900 portrait frames at mean SSIM 0.988699 using the local diff command. The slider samples use the same scene designs as the timing tests. Their scores are independent of the Modal timing runs.

## Lower-level checks

- **CPU replay.** The same compiled 120-frame HFZ1 file produced identical raw RGBA bytes with Linux Rattle and the portable Apple Silicon build. SHA-256 is `fffa42612e073a4f1f910e545059322f3c1be5111ca2439a41c8ed8665f2ca39`. The main Linux executable is 196,512 bytes. The JS host, FFmpeg and companion programs are separate.
- **Texture sampling.** The 60-frame profile fell from 1.862 s to 0.220 s after adding an aligned texture path and avoiding redundant clears. Both profiles have the same pixel digest. This measures only replay of that specific prepared stream.
- **GPU correctness.** Fourteen 96 × 64 cases of eight frames each were byte-identical to the CPU comparison on Apple M1 Metal, M1 OpenCL, M1 Vulkan via MoltenVK and NVIDIA L4 OpenCL. A custom shader was exercised on each backend. Encoded outputs from arbitrary scenes can still differ.
- **Memory.** A simple solid background and moving rounded box were replayed for 900 frames per size with output discarded. Peak process RSS measured with GNU time on Linux was 8,433,664 bytes at 1080 × 1920 and 33,337,344 bytes at 3840 × 2160. The timing was 0.398 s and 2.270 s respectively. This deliberately excludes the authoring host, decoding, audio and encoding. A real export will need more memory.
- **Images.** 124 PNG cases, 53 JPEG cases, 24 animated GIF sequences and 13 invalid files passed on Linux and macOS. The minimum JPEG PSNR over the test set was 66.99 dB against Pillow. Sources are synthetic. The PNG test covers all five filters and Adam7. File formats follow the [PNG specification](https://www.w3.org/TR/png-3/), [DEFLATE](https://www.rfc-editor.org/rfc/rfc1951.html), [JPEG T.81](https://www.itu.int/rec/T-REC-T.81/en) and [GIF89a](https://www.w3.org/Graphics/GIF/spec-gif89a.txt).
- **Audio.** Nine synthetic click tracks from 60 to 190 BPM passed. Four tone measurements were compared against FFmpeg's EBU R128 filter. The native helper implements 48 kHz K-weighting and the host estimates gated loudness from short energy blocks. See [ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770). This test does not certify a broadcast loudness meter.
- **Validation.** Version 0.3.1 passed 44 macOS suites and 31 Linux suites. These profiles overlap. The Linux run used a network-isolated CPU container. The separate 0.3.0 profile passed 34 Linux suites, including additional Docker isolation and service checks. The unchanged native targets retain their earlier replay, memory and toolchain measurements. AWS and Cloud Run were not deployed. The [evidence collector](../tools/evidence.py) cross-checks the saved test data against the staged binaries.

## Reproduce

From a source checkout install the locked dependencies and build a CPU target per the [README](../README.md). The default suite uses Python 3.10+, FFmpeg, ffprobe and the selected CPU executable. Install optional dependencies to include the CanvasKit checks.

```sh
pnpm test
pnpm test:hyperframes
pnpm test:analysis
pnpm test:images
pnpm test:mesh
pnpm test:skia
pnpm test:vectors
pnpm test:paint
pnpm test:timing
pnpm test:html
```

With Chrome and the reference renderer installed, enable direct template and export comparisons.

```sh
HFZ_STOCK=1 pnpm test:hyperframes
HYPERFRAMES="$PWD/node_modules/.bin/hyperframes" HFZ_STOCK_WORKERS=auto HFZ_STOCK_SOFTWARE=1 RUNS=3 python3 tools/baseline.py
HYPERFRAMES="$PWD/node_modules/.bin/hyperframes" HFZ_SCENARIO=portrait HFZ_STOCK_WORKERS=auto RUNS=3 python3 tools/baseline.py
```

For a second reference installation set `HFZ_HF_ROOT` to the installed package folder and `HYPERFRAMES` to its binary. Set `HFZ_IMAGE` to the image reader and run `uv run --no-project --with pillow python tests/images.py --full` for differential checks.

The extended profile requires Rust with the Wasm target, Cargo dependencies, FFI build prerequisites, Bun, Chrome, an FFmpeg build with the tested encoders and AnTT. GPU tests require a compatible native driver. Select one backend on systems with a single driver. The Linux extension profile additionally uses the optional [reference setup](EXTENSIONS.md), Docker image and Docker daemon.

```sh
pnpm build:wasm
pnpm build:ffi
pnpm build:gpu
pnpm build:codec
python3 tools/suite.py --full --gpu metal --stress
python3 tools/suite.py --extensions --docker --codecs --stress
```

The following commands request a **billable** isolated Modal worker using configured credentials. The local files `build/hfz-linux-x86_64` and `build/hfz-gpu-linux-x86_64` must exist first.

```sh
HFZ_STOCK=1 HFZ_REFERENCE=0.10.57 modal run tools/modal/render.py --runs 3
HFZ_STOCK=1 HFZ_REFERENCE=0.10.57 modal run tools/modal/render.py --runs 3 --scenario portrait
HFZ_STOCK=1 HFZ_REFERENCE=0.9.21 modal run tools/modal/render.py --runs 3
HFZ_STOCK=1 HFZ_REFERENCE=0.9.21 modal run tools/modal/render.py --runs 3 --scenario portrait
```

All measurements are samples from a particular machine, version and fixture. Keep the browser policy, media files, encoder settings, worker count and output verification together when comparing a new result.
