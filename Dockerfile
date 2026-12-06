FROM docker.io/library/node:26-bookworm AS node

FROM node AS revision
COPY nix/flake.lock /tmp/flake-lock.json
RUN node -p "require('/tmp/flake-lock.json').nodes.libtailscale.locked.rev" > /tmp/libtailscale-rev

FROM docker.io/library/golang:1.27.4-bookworm AS native
ARG LIBTAILSCALE_REV
COPY --from=revision /tmp/libtailscale-rev /tmp/libtailscale-rev
WORKDIR /src
RUN git init && git remote add origin https://github.com/tailscale/libtailscale \
    && git fetch --depth=1 origin "${LIBTAILSCALE_REV:-$(cat /tmp/libtailscale-rev)}" && git checkout --detach FETCH_HEAD \
    && CGO_ENABLED=1 go build -trimpath -buildmode=c-shared -o /tmp/libtailscale.so .

FROM node AS addon
WORKDIR /src
COPY --from=native /src/tailscale.h /usr/local/include/tailscale.h
COPY native/ native/
COPY scripts/build.mjs scripts/
RUN LIBTAILSCALE_INCLUDE_DIR=/usr/local/include node scripts/build.mjs

FROM docker.io/oven/bun:debian
COPY --from=native /tmp/libtailscale.so /usr/local/lib/libtailscale.so
COPY --from=addon /src/build/tailscale.node /usr/local/lib/tailscale.node
ENV LIBTAILSCALE_SO_PATH=/usr/local/lib/libtailscale.so \
    TAILSCALE_JS_ADDON_PATH=/usr/local/lib/tailscale.node
