# SDK and player

The CLI and all SDKs use the same Hyperframes rendering pipeline. Keep the CLI, SDKs and binaries on the same release. Time values are seconds unless a field explicitly names frames or milliseconds. Ranges of frame indices are half-open. An index of 0 selects the first frame.

## JavaScript

Install `hf-zero-0.1.0.tgz` with pnpm. The following ES module assumes an existing project and a new output path. From a checkout you can import `./sdk/index.mjs` directly.

```js
import { compatibility, inspect, renderMedia, renderStill, makeCancelSignal } from 'hf-zero'

const input = './project'
const plan = compatibility(input)
if (plan.route !== 'native') throw new Error(JSON.stringify(plan.findings))
const scene = await inspect(input)
console.log(scene.id, scene.width, scene.height, scene.durationInFrames)

const job = makeCancelSignal()
const movie = await renderMedia({
  input,
  output: 'movie.mp4',
  fps: 30,
  cancelSignal: job.cancelSignal,
  onProgress: event => console.log(event.progress)
})
const { data } = await renderStill({ input, frame: 0 })
console.log(movie.output, movie.frames, data.byteLength)
```

Call `job.cancel()` from a UI control or another handler while the promise is pending. An ordinary `AbortSignal` is also accepted as `signal`. With no output path, still, audio and movie calls read the completed file into memory. Specify an output path for long jobs.

- `getCompositions` and `selectComposition` read entries, defaults and timing. `compile` produces an asynchronous HFZ1 stream. Consume it exactly once and close unused scenes.
- `renderFrames` writes a sequence to `outputDir`. `stitchFramesToVideo` combines a numbered sequence, optionally with an audio file. `renderAudio` writes or returns the mix. See [SDK tests](../tests/sdk.mjs).
- `analyzeAudio` returns peaks, bands, beat times, BPM and integrated LUFS. Silence can yield null for tempo and loudness. `hfz analyze track.wav -f 30` maps the measurements to a 30 fps animation clock.
- `bundle` and `verifyBundle` build and verify a local project package. List dynamic dependencies explicitly when they are absent from the evaluated samples.
- `hf-zero/motion`, `hf-zero/paths` and `hf-zero/shapes` expose animation helpers. The [motion tests](../tests/motion.mjs) illustrate the supported signatures.

## JSX as an optional HTML template

You can author HTML directly or generate it once from local JSX components. Save this file as `title.tsx`. The compiler runs trusted template code and emits ordinary HTML. The browser or native renderer receives the same resulting file.

```tsx
import { Composition, Clip, Timeline } from 'hf-zero/html'

export default function Title({ title = 'Hello' }: { title?: string }) {
  return (
    <Composition id="card" width={1280} height={720} duration={3}
      style={{ background: '#101413', color: 'white' }}>
      <Clip id="title" duration={3} style={{ position: 'absolute', left: 80, top: 240, fontSize: 90 }}>
        {title}
      </Clip>
      <Timeline id="card">{'tl.from("#title", {y: 60, duration: 0.6}, 0)'}</Timeline>
    </Composition>
  )
}
```

```sh
hfz html title.tsx -o card/index.html --variables '{"title":"Hello, Hyperframes"}'
hfz render card -o card.mp4
```

The programmatic entry point is `compileHTML` from `hf-zero/jsx`. It accepts local component imports, React and the supplied helpers. It returns a string in `html` when `output` is omitted. No React runtime is shipped inside the HTML. Keep relative asset paths valid from the generated page. Other frameworks' video components use a [separate importer](EXTENSIONS.md).

## Python

The Python package is a client of the installed CLI. On a POSIX system with `uv` and the JavaScript package installed locally, run the following from the full bundle root.

```sh
uv venv .venv
uv pip install build/dist/hf_zero-0.1.0-py3-none-any.whl
export HFZ_CLI="$PWD/src/cli.mjs"
```

```python
from pathlib import Path
import hfzero

info = hfzero.select_composition("example", "demo")
print(info["durationInFrames"])
Path("poster.png").write_bytes(hfzero.render_still("example", frame=45))
hfzero.render_media("example", "demo.mp4", fps=30)
```

Use `.venv/bin/python` to run the script. An installed `hfz` on PATH is also sufficient. Set `HFZ_RUNTIME` to change the script runtime. The client supports asynchronous work, raw RGB or RGBA, callbacks and a cancellation source. [Python API tests](../tests/python-sdk.py) cover both file and memory calls.

## Rust and native bindings

Use `hfzero = { path = "sdk/rust" }` from an appropriate Cargo manifest or unpack the release crate. [Rust usage](../sdk/rust/README.md) shows the explicit paths to `src/cli.mjs` and a CPU executable. Replace the Linux executable with `build/hfz-portable-darwin-arm64` for a packaged Apple Silicon build. The Rust client invokes Node for HTML and supports direct binary replay of trusted HFZ1 data.

The optional `pnpm build:ffi` workflow uses a Rust toolchain, C compiler, Python development headers, Node headers and Cargo dependencies. `pnpm test:ffi` exercises the C ABI, N-API, ctypes and PyO3 path. These bindings decode a prepared HFZ1 file and return individual frames. They use the portable compiler.

## Browser

Serve the player and the Wasm file over HTTP. Preserve the relative locations of `index.mjs`, `decode.mjs` and `worker.mjs` or explicitly set the worker URL. The HTML example assumes the full bundle is mounted at the HTTP root. In production serve only the required files.

```html
<script type="module" src="/sdk/player/index.mjs"></script>
<hfz-player src="/build/rattle-demo.hfz" wasm="/build/hfz.wasm"
            fps="30" style="display:block;width:100%" muted></hfz-player>
```

Use `play()`, `pause()` and `seek(frame)`. Supply a separately served audio track when required. The decoder indexes texture changes to support seeking without replaying every previous frame. React applications can import `Player`, `Thumbnail`, `Sequence`, `Series`, `Loop`, `Freeze` and `TransitionSeries` from `hf-zero/react`. `hf-zero/webcodecs` and `hf-zero/media-parser` contain browser media helpers. Browser codec availability varies. See [browser tests](../tests/web.mjs).

## MCP over stdio

Run `hfz mcp /absolute/path/to/project` through an MCP client. Use an absolute CLI executable or point the client at `node` with the absolute `src/cli.mjs` path, followed by `mcp` and the project root. The [server](../src/server.mjs) advertises 24 tools for inspection, rendering, diagnostics, audio, captions, comparisons, bundles and interchange. Each call is scoped to a project root. Choose a trusted folder and keep private material outside it.
