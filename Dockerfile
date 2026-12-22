FROM node:22-bookworm-slim AS build
WORKDIR /opt/hfz
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev pkg-config libavformat-dev libavcodec-dev libswscale-dev libswresample-dev && rm -rf /var/lib/apt/lists/*
RUN corepack enable pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --ignore-scripts --frozen-lockfile
COPY engine/codec.c ./engine/codec.c
COPY tools/codec.sh ./tools/codec.sh
RUN bash tools/codec.sh

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-liberation fonts-dejavu-core ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/hfz
COPY --from=build /opt/hfz/node_modules ./node_modules
COPY --from=build /opt/hfz/build/hfz-codec ./build/hfz-codec
COPY package.json ./
COPY src ./src
COPY sdk/index.mjs ./sdk/index.mjs
COPY build/hfz-linux-x86_64 ./build/hfz-linux-x86_64
COPY build/hfz-mesh-linux-x86_64 ./build/hfz-mesh-linux-x86_64
COPY build/hfz-image-linux-x86_64 ./build/hfz-image-linux-x86_64
COPY build/hfz-dsp-linux-x86_64 ./build/hfz-dsp-linux-x86_64
RUN chmod 755 build/hfz-dsp-linux-x86_64 build/hfz-image-linux-x86_64 build/hfz-linux-x86_64 build/hfz-mesh-linux-x86_64 && mkdir -p /opt/hfz/empty
ENV HFZ_ENGINE=/opt/hfz/build/hfz-linux-x86_64 NODE_ENV=production HOME=/tmp
USER 65532:65532
ENTRYPOINT ["node","src/cli.mjs"]
