# Local services and distributed rendering

The default CLI stays on one machine. Both the queue and the distributed coordinator are optional. The release tests did not use AWS or Google Cloud accounts. The [service licensing terms](LICENSING.md) apply if customers control rendering through a monetized product.

## Local coordination

Run the same coordinator against a local object store first. Use fresh output and store paths.

```sh
hfz cloud-render project -o distributed.mp4 --provider local --root ./objects --frames-per-chunk 30
hfz cloud-still project -o still.png --provider local --root ./objects --time 1
```

The coordinator evaluates trusted project HTML and dependencies. It stores a prepared HFZ1 stream for each chunk, sends the worker an object key plus expected digest, checks the returned output, orders chunks and assembles the finished media. Audio is mixed once. Workers receive compiled programs. They need compatible executables, FFmpeg and ffprobe.

A single prepared chunk is limited to 256 MiB. Lower `--frames-per-chunk` for moving footage or large raster layers. A 1080 × 1920 RGBA video texture alone uses about 7.91 MiB per changed frame. Encoding, storage and data transfer can dominate distributed workloads. The local coordinator must stay alive until the job finishes.

```js
import { startRender, getRenderProgress } from 'hf-zero/cloud'

const job = await startRender({
  provider: 'local',
  root: './objects',
  input: './project',
  output: './distributed.mp4',
  framesPerChunk: 30,
  concurrency: 2
})
console.log(await getRenderProgress(job))
console.log(await job.done)
```

Other exports include `renderCloud`, `waitForCompletion`, `cancelRender`, `deleteRender`, `deploySite`, `getSites` and `deleteSite`. Supply the pinned site digest when rendering a stored project. Deletion removes the stored job or site. Only invoke it after retaining required artifacts. [Coordination tests](../tests/cloud.mjs) compare every decoded frame and audio. [Deployment tests](../tests/deployment.mjs) exercise the site and handler paths.

## Isolated Docker worker

From a Linux x86-64 AVX2 checkout, build the Linux targets first. The full release bundle has them already.

```sh
docker build -t hfzero:local .
pnpm hfz render example -o isolated.mp4 --isolate
docker build -f cloud/Dockerfile -t hfzero:cloud .
```

The [Docker wrapper](../src/isolation.mjs) restricts file types and paths, caps input at 96 MiB and 2,048 files, uses UID 65532, drops capabilities, blocks additional privileges, uses a read-only root and disables networking. The tested Linux host reported an active seccomp filter and no network interface beyond loopback. It enforced the memory limit but lacked the swap limit. Check your host’s [Docker configuration](https://docs.docker.com/engine/security/seccomp/). This is a defense in depth measure with no independent security audit. Local `--isolate` and remote compiled-chunk jobs have different protocols.

## HTTP queue

Use a high-entropy `HFZ_SERVER_TOKEN` of at least 32 characters supplied by your secret manager. Keep it out of templates, source control and URLs. Start `hfz serve --port 4174`. It binds to the loopback interface by default. The API expects a bearer token except for signed upload and download URLs.

| Method and route | Purpose |
| --- | --- |
| `POST /v1/uploads` | Reserve a one-use expiring upload slot |
| `PUT` to the signed URL | Supply a validated `hfz-project/1` package |
| `POST /v1/jobs` | Submit the upload ID, mode, extension and allowed options. An idempotency key is supported. |
| `GET /v1/jobs` or `GET /v1/jobs/{id}` | Inspect queue or job state |
| `POST /v1/jobs/{id}/cancel` or `/retry` | Request cancellation or a new attempt |
| `GET /v1/jobs/{id}/artifact` | Obtain an expiring artifact link |
| `DELETE /v1/jobs/{id}` | Remove a retained job |
| `GET /metrics` or `/metrics/cloudwatch` | Inspect Prometheus or CloudWatch data |

See the [complete upload and export test](../tests/service.mjs). A job can contain `{"uploadId":"…","mode":"still","ext":"png","options":{"time":0.125}}`. The service provides bounded local coordination. Arrange TLS, ingress, tenant isolation, quota enforcement, retention and operational monitoring before exposing it to other networks. The CLI supports local traces through `--trace` and explicit OTLP export through `--otlp`. Webhook support includes signatures, time checks and retries.

## Provider adapters

- **AWS Lambda** uses S3 for programs, artifacts and state. Configure `--provider lambda`, `--region`, `--bucket` and `--function-name` with a deployed worker. Use a private bucket and restricted execution role. `hf-zero/lambda` provides image configuration, ZIP packaging and custom runtime support. ZIP deployments must supply matching Linux FFmpeg and ffprobe through the bundle or a layer. The custom runtime additionally needs Node.
- **Cloud Run** uses GCS and authenticated HTTP. Configure `--provider cloudrun`, `--bucket`, `--service-url` and the project and region. The container expects `HFZ_PROVIDER=cloudrun` and `HFZ_BUCKET`. Ensure the caller can invoke only the intended service and read or write the intended object prefix.

`deploymentRequest` constructs a provider request. The image deployment helper `deploy` defaults to a dry run. Uploading images and applying changes are separate operations requiring a real account. The project contains no credentials. Real IAM policy behavior, billing, production latency and autoscaling remain unverified. Test results cover local Lambda and Cloud Run emulators, a container health check, two ZIP layouts, a Linux handler and signed S3 requests against a local mock.
