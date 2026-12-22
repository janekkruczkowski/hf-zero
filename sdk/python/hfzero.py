"""Synchronous and asynchronous Python API to a local HF Zero installation."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import contextlib
import threading
import struct
import zlib

__version__ = "0.1.0"


class RenderError(RuntimeError):
    def __init__(self, message, details=None):
        super().__init__(message)
        self.details = details or {}
        self.code = self.details.get("code", "HFZ_ERROR")


class RenderCancelledError(RenderError):
    def __init__(self):
        super().__init__("Render cancelled", {"code": "HFZ_CANCELLED"})


class CancelSignal:
    """A reusable, thread-safe cancellation source for sync and async jobs."""

    def __init__(self):
        self._event = threading.Event()
        self._lock = threading.Lock()
        self._listeners = set()

    def cancel(self):
        with self._lock:
            if self._event.is_set():
                return
            self._event.set()
            listeners = tuple(self._listeners)
        for stop in listeners:
            with contextlib.suppress(ProcessLookupError):
                stop()

    @property
    def aborted(self):
        return self._event.is_set()

    def is_cancelled(self):
        return self.aborted

    def is_set(self):
        return self.aborted

    def wait(self, timeout=None):
        return self._event.wait(timeout)

    def reset(self):
        with self._lock:
            if self._listeners:
                raise RuntimeError("Wait for cancelled renders to finish before resetting")
            self._event.clear()

    def check(self):
        if self.aborted:
            raise RenderCancelledError()

    @contextlib.contextmanager
    def _listen(self, stop):
        with self._lock:
            self.check()
            self._listeners.add(stop)
        try:
            yield
        finally:
            with self._lock:
                self._listeners.discard(stop)


def version():
    return __version__


def parse_rscene_config(text):
    """Read CONFIG metadata for the optional RSCENE interchange format."""
    keys = ("width", "height", "fps", "duration")
    limits = (2**31 - 1, 2**31 - 1, 1_000_000, 2**32 - 1)
    result = dict(zip(keys, (640, 360, 30, 120)))
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 5 or fields[0] != "CONFIG":
            continue
        try:
            values = tuple(map(int, fields[1:5]))
        except ValueError:
            continue
        if all(0 < n <= limit for n, limit in zip(values, limits)):
            result.update(zip(keys, values))
    return result


def encode_png(rgb24, width, height):
    """Create a lossless 8-bit RGB PNG using the standard library."""
    if not (0 < width <= 8192 and 0 < height <= 8192 and len(rgb24) == width * height * 3):
        raise ValueError("Invalid RGB24 shape")
    def chunk(name, data):
        body = name + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))
    head = struct.pack(">2I5B", width, height, 8, 2, 0, 0, 0)
    step = width * 3
    compressor = zlib.compressobj()
    image = bytearray()
    for offset in range(0, len(rgb24), step):
        image.extend(compressor.compress(b"\0" + bytes(rgb24[offset:offset+step])))
    image.extend(compressor.flush())
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", image) + chunk(b"IEND", b"")


def _prefix():
    custom = os.environ.get("HFZ_CLI")
    local = Path(__file__).resolve().parents[2] / "src" / "cli.mjs"
    runtime = os.environ.get("HFZ_RUNTIME", "node")
    if custom:
        return [runtime, custom] if custom.endswith((".js", ".mjs")) else [custom]
    if local.is_file():
        return [runtime, str(local)]
    if shutil.which("hfz"):
        return ["hfz"]
    raise RenderError("Set HFZ_CLI to an installed hfz command or src/cli.mjs")


def _args(source, command, output, progress, options):
    args = [*_prefix(), str(source), command, "--json"]
    if output is not None:
        args.append(str(output))
    if progress:
        args.append("--progress")
    for key, value in options.items():
        if value is None or value is False:
            continue
        if key == "frame_range" and isinstance(value, (tuple, list)):
            value = f"{value[0]}-{value[1]}"
        name = {"composition_id": "comp", "input_props": "props", "image_format": "format",
                "motion_blur_samples": "samples", "motion_blur_filter": "filter", "engine_bin": "engine"}.get(key, key)
        option = "--" + name.replace("_", "-")
        if value is True:
            args.append(option)
        else:
            raw = json.dumps(value, ensure_ascii=False) if isinstance(value, (list, dict)) else str(value)
            args.append(option + "=" + raw)
    return args


def _raise(stderr):
    for line in reversed(stderr.splitlines()):
        try:
            details = json.loads(line)
        except ValueError:
            continue
        if isinstance(details, dict) and "message" in details:
            raise RenderError(details["message"], details)
    raise RenderError(stderr.strip() or "Renderer exited without a result")


def _consume(line, on_progress, on_frame, prior):
    value = json.loads(line)
    if not isinstance(value, dict) or not (on_progress or on_frame):
        return value
    kind = value.get("type")
    if kind == "result":
        return value["result"]
    if kind == "progress" and on_progress:
        on_progress(value)
    elif kind == "frame" and on_frame:
        on_frame(value)
    else:
        return prior
    return prior


def run(source, command, output=None, *, on_progress=None, on_frame=None, cancel_signal=None, **options):
    signal = cancel_signal or CancelSignal()
    signal.check()
    args = _args(source, command, output, on_progress or on_frame, options)
    result = None
    # Do not block a long render on a filled stderr pipe.
    with tempfile.TemporaryFile(mode="w+t", encoding="utf-8") as err:
        with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=err, text=True, encoding="utf-8") as p:
            try:
                with signal._listen(p.terminate):
                    for line in p.stdout:
                        result = _consume(line, on_progress, on_frame, result)
                    status = p.wait()
                    signal.check()
                if status:
                    err.seek(0)
                    _raise(err.read())
            except BaseException:
                if p.poll() is None:
                    p.terminate()
                raise
    return result


async def run_async(source, command, output=None, *, on_progress=None, on_frame=None, cancel_signal=None, **options):
    signal = cancel_signal or CancelSignal()
    signal.check()
    loop = asyncio.get_running_loop()
    args = _args(source, command, output, on_progress or on_frame, options)
    with tempfile.TemporaryFile(mode="w+b") as err:
        proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE, stderr=err, limit=16 << 20)
        result = None
        try:
            def stop():
                if proc.returncode is None:
                    with contextlib.suppress(ProcessLookupError):
                        proc.terminate()
            with signal._listen(lambda: loop.call_soon_threadsafe(stop)):
                async for line in proc.stdout:
                    result = _consume(line, on_progress, on_frame, result)
                status = await proc.wait()
                signal.check()
            if status:
                err.seek(0)
                _raise(err.read().decode("utf-8", errors="replace"))
        finally:
            if proc.returncode is None:
                proc.terminate()
                await proc.wait()
        return result


def inspect(source, **opts):
    return run(source, "inspect", **opts)


def get_compositions(source, **opts):
    return run(source, "compositions", **opts)


def select_composition(source, id=None, **opts):
    return inspect(source, comp=id, **opts)


def render_media(source, out, **opts):
    return run(source, "render", out, **opts)


def render_audio(source, out, **opts):
    return run(source, "audio", out, **opts)


def render_still(source, out=None, **opts):
    if out is not None:
        return run(source, "still", out, **opts)
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "frame.png"
        run(source, "still", target, **opts)
        return target.read_bytes()


def render_still_file(source, out, frame=0, **opts):
    return render_still(source, out, frame=frame, **opts)


def render_still_raw(source, frame=0, *, alpha=False, **opts):
    """Return (pixels, width, height) in row-major RGB24 or straight RGBA."""
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / ("image.rgba" if alpha else "image.rgb")
        meta = run(source, "still", target, frame=frame, **opts)
        pixels = target.read_bytes()
        w, h = meta["width"], meta["height"]
        if len(pixels) != w * h * (4 if alpha else 3):
            raise RenderError("Unexpected raw frame size")
        return pixels, w, h


def render_frames(source, out, **opts):
    return run(source, "frames", out, **opts)


def stitch_frames_to_video(folder, out, **opts):
    return run(folder, "stitch", out, **opts)


def compile_scene(source, out=None, **opts):
    if out is not None:
        return run(source, "compile", out, **opts)
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "scene.hfz"
        run(source, "compile", target, **opts)
        return target.read_bytes()
