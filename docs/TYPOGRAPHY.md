# Native text compared with Hyperframes

The original HF Zero 0.3.1 benchmark exposed differences in letter positions and stroke weight. This follow-up compares two layouts against the saved Hyperframes 0.10.57 browser export on Linux. It is an image test. The original L4 timings do not measure this change.

## Setup

We generated the drawing commands offline with Node 22 on Debian Bookworm ARM64. The system fonts included Liberation Sans and DejaVu Sans. The original and revised commands were replayed on the same Apple M1 using Metal. FFmpeg encoded both at 1080 × 1920, H.264 CRF 16 and 30 fps. The control drawing stream matched the SHA-256 from the earlier Linux x86-64 run on Modal. The revised stream has not been timed on that L4.

All 1,480 timestamps matched. The scores cover the whole frame. The revised layout improved SSIM, VMAF and PSNR on every frame of this project.

| Metric | Extended profile | Linux profile |
| --- | ---: | ---: |
| Mean SSIM | 0.973433 | 0.991728 |
| Minimum SSIM | 0.948908 | 0.985928 |
| Mean VMAF | 51.69 | 81.13 |
| Pooled PSNR | 27.10 dB | 34.54 dB |
| Pixels differing by at least 16 luma levels | 2.001% | 1.054% |
| Frame 941, VMAF | 53.74 | 96.79 |
| Frame 1302, VMAF | 28.95 | 48.07 |

The closing title remains the weakest VMAF frame. Browser font rasterization, subpixel positioning, fallback glyphs and antialiasing can still differ. [Per-frame data](typography-frames.csv) uses zero-based frame numbers. Columns marked old and new refer to the extended and Linux profiles respectively.

## Why the profile depends on the target

In a separate end-to-end check on macOS, the original and updated default HF Zero MP4s matched byte for byte. Against the local Mac browser export, the original profile scored 0.9910 mean SSIM and 79.75 mean VMAF. Forcing Linux settings on the Mac lowered those scores to 0.9703 and 46.84. The appropriate reference is the renderer and OS used for delivery.

For comparisons use the same local assets and run the [frame analysis](../tools/benchmarks/frames.py) against the intended reference. Pin font files and weights in the project where possible. If an exact match is required, use the official renderer on the reference system.
