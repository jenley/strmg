FROM rust:1.96-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates wget && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/strmg /usr/local/bin/
COPY public/ /app/public/
WORKDIR /app
EXPOSE 4200

HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:4200/api/health || exit 1

CMD ["strmg", "serve"]
