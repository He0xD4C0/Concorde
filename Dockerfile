# syntax=docker/dockerfile:1
FROM oven/bun:1.4.4 AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ libnode-dev && rm -rf /var/lib/apt/lists/*
ENV npm_config_nodedir=/usr
WORKDIR /src
ARG TARGETARCH
ARG OPENCODE_VERSION
ARG OPENCODE_CHANNEL=latest
RUN --mount=type=bind,source=.,target=/src,rw \
    --mount=type=cache,target=/var/cache/bun,sharing=locked \
    OPENCODE_VERSION="$(bun script/product-version.ts)" && export OPENCODE_VERSION && \
    BUN_INSTALL_CACHE_DIR=/var/cache/bun bun install --frozen-lockfile --no-progress && \
    case "$TARGETARCH" in amd64) tag=linux-x64 ;; arm64) tag=linux-arm64 ;; *) exit 1 ;; esac && \
    OPENCODE_TARGET="$tag" bun run --cwd packages/cli script/build.ts --skip-install --skip-web-ui && \
    cp -r "packages/cli/dist/cli-$tag/bin" /product && mv /product/opencode /product/concorde && \
    cp LICENSE README.md /product/ && cp script/package-tar.py /package-tar.py && \
    printf '%s' "$OPENCODE_VERSION" > /product-version

FROM build AS archive-files
ARG TARGETARCH
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac && \
    mkdir /archive && python3 /package-tar.py "/archive/Concorde-core-linux-$arch-$(cat /product-version).tar.gz" /product .

FROM scratch AS core-archive
COPY --from=archive-files /archive/ /

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap chromium ca-certificates git ripgrep && \
    rm -rf /var/lib/apt/lists/* && useradd --create-home --uid 10001 concorde && \
    install -d -o concorde -g concorde /projects
COPY --from=build /product /opt/concorde
USER concorde
WORKDIR /projects
ENV PATH="/opt/concorde:${PATH}" CONCORDE_BROWSER_EXECUTABLE=/usr/bin/chromium
EXPOSE 4096
ENTRYPOINT ["concorde"]
CMD ["serve", "--hostname", "0.0.0.0", "--port", "4096"]
