# Third-party software

Original HF Zero files are covered by [LICENSE](LICENSE). Dependencies and separately installed integrations keep their own terms. A separately negotiated service license covers only rights the licensor controls.

## Runtime

The production graph is pinned in [pnpm-lock.yaml](pnpm-lock.yaml). Node, Bun and FFmpeg are provided by the operator. The engine uses [GSAP](https://gsap.com/standard-license/) for the timeline of HTML compositions. The bundled family mappings use Inter, Roboto, Montserrat, JetBrains Mono, League Gothic, Outfit and EB Garamond from Fontsource. The font files are installed along with their license files by pnpm. No brand assets or private typefaces are shipped in this repository.

Animation geometry uses svg-path-commander (MIT), d3-interpolate-path (BSD-3-Clause), simplex-noise (MIT) and culori (MIT). The layout and drawing integrations include Yoga, LinkeDOM, parse5, PostCSS, @napi-rs/canvas and fontkit. See the installed package manifests and notices for the complete versions and terms. Hardware encoders, cloud SDKs and browser drivers have their own requirements.

Local animation and 3D loaders use [dotLottie](https://github.com/LottieFiles/dotlottie-web), [Rive](https://github.com/rive-app/rive-wasm), [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss), [glTF Transform](https://github.com/donmccurdy/glTF-Transform) and [gl-matrix](https://github.com/toji/gl-matrix). React and esbuild provide optional HTML template authoring. These packages are installed from the registry, including any WebAssembly modules contained in the packages.

## Optional software

[CanvasKit](https://skia.org/docs/user/modules/canvaskit/) is the optional WebAssembly implementation of Skia used for display lists and SkSL. It has its own notices. An installation that skips optional dependencies will lack this module and the optional cloud SDKs.

[HeyGen's Hyperframes](https://github.com/heygen-com/hyperframes) defines the project format. The official CLI is a separately installed test reference and optional compatibility backend. Its [Apache 2.0 license](https://github.com/heygen-com/hyperframes/blob/main/LICENSE) applies to that software. The distribution excludes the official CLI and its starter templates.

[codejunkie99's ZeroChrome](https://github.com/codejunkie99/zerochrome) inspired the approach and served as a comparison target. The [symbol index](docs/symbols.csv) records declaration names, paths, line numbers, source links and HF Zero's own workflow and test mappings. The published archives exclude ZeroChrome source files, fixtures and binaries. The optional extension commands obtain a separate checkout. Its [custom license](https://github.com/codejunkie99/zerochrome/blob/7314f7168bce61e7de83dfa598fbcb44548b20d1/LICENSE) includes a restriction concerning Anthropic and Claude. Anyone redistributing copies or substantial portions of ZeroChrome must retain the notices and restriction specified in section 1. Optional TSX inputs may use further third-party packages.

[Rattle](https://github.com/anthropics/rattle) and AnTT are external toolchains. The portable binary, WASM and GPU builds use Rust. GPU dependencies are pinned in [gpu/Cargo.lock](gpu/Cargo.lock). The codec helper links dynamically to the operator's libav libraries. See [FFmpeg](https://ffmpeg.org/legal.html) for build-specific licensing information.

The binary distribution includes the [Rattle standard library notices](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) in `build/notices/rattle-notices.txt`, together with the Rust and GPU notices in the same directory. Preserve the relevant notices when redistributing binaries.

This project is independent of the authors and vendors named above.
