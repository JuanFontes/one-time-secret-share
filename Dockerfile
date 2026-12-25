FROM rust:1.100-alpine3.23 AS build
ARG TARGETARCH
RUN apk add --no-cache musl-dev gcc
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY app/templates/ app/templates/
COPY app/static/ app/static/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target,id=secret-share-musl-${TARGETARCH} \
    cargo build --locked --release && cp target/release/secret-share /secret-share

FROM alpine:3.25
LABEL org.opencontainers.image.source="https://github.com/JuanFontes/one-time-secret-share" \
      org.opencontainers.image.licenses="MIT"
RUN mkdir -m 0700 /data && chown 10001:10001 /data
COPY --from=build /secret-share /usr/local/bin/secret-share
COPY LICENSE app/static/lucide-license.txt app/static/qrcode-license.txt /usr/share/licenses/secret-share/
USER 10001:10001
ENV SECRET_SHARE_DATA_DIR=/data PORT=5050
EXPOSE 5050
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=2 CMD ["secret-share", "check"]
ENTRYPOINT ["secret-share"]
CMD ["serve", "--bind", "0.0.0.0"]
