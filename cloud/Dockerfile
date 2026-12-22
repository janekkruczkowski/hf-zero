FROM hfzero:local
WORKDIR /opt/hfz
COPY cloud ./cloud
COPY sdk/player ./sdk/player
USER 65532:65532
ENTRYPOINT ["node","cloud/entry.mjs"]
