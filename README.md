# Trading dashboard

An Angular dashboard for fictional market data. The producer starts with five instruments and generates 100 trades per batch at a requested interval of 500 ms. Settings lets you configure the next run.

## Run locally

Install Node.js and npm at the versions in `.nvmrc` and `package.json`, Rust via [rustup](https://rustup.rs/), and [wasm-pack 0.15.1](https://github.com/wasm-bindgen/wasm-pack/releases/tag/v0.15.1). Rustup uses `rust-toolchain.toml` for the pinned Rust version and `wasm32-unknown-unknown` target. A native linker is required for Rust tests.

```sh
npm ci
npm start
```

Open [localhost:4200](http://localhost:4200). Startup, Angular tests, and production builds run `npm run wasm:build` first. That command compiles the crate and writes wasm-bindgen's web bindings, TypeScript declarations, and binary to the ignored `wasm/market-producer/pkg/` directory. The first build may download tools such as `wasm-opt`. Restart the dev server after Rust changes to rebuild Wasm.

```sh
npm run test:rust
npm test -- --watch=false
npm run lint
npm run format:check
npm run build
```

## Architecture

```mermaid
classDiagram
  class WorkerEntry["market-producer.worker.ts"]

  AppShell ..> MarketDataService : reads producer status
  Dashboard ..> MarketDataService : reads metrics and controls the run
  Settings ..> MarketDataService : applies settings
  MarketDataService --> WorkerEntry : exchanges typed worker messages
  WorkerEntry --> ProducerController : delegates commands
  ProducerController *-- MarketProducer : owns the Wasm instance
  MarketProducer *-- Producer : owns Rust simulation and metrics
```

## Simulation and metrics

Rust owns the stable 50-symbol fictional catalog and creates one market state and accumulator for each configured symbol. SplitMix64 randomly selects an instrument for each trade, with replacement. The worker supplies a 64-bit seed from Web Crypto. Fixed seeds reproduce batches in tests.

Each instrument starts at a mid-price of 2,500–25,000 cents. Each trade moves that instrument's mid-price by up to 12 cents in either direction, bounded to 100–100,000 cents. The bid and ask sit 1–5 cents below and above the mid-price. The trade executes at either quote, with 1–500 units traded and 0–2,000 units on each side of the book.

| Metric     | Calculation                                                                               |
| ---------- | ----------------------------------------------------------------------------------------- |
| Last price | Latest trade price                                                                        |
| Spread     | Latest ask price − latest bid price                                                       |
| Volume     | Sum of executed quantities                                                                |
| VWAP       | Sum of trade price × quantity, divided by cumulative volume                               |
| Imbalance  | (Latest bid quantity − latest ask quantity) / (latest bid quantity + latest ask quantity) |

Prices and notionals use integer cents. Rust keeps exact integer totals in `u64` volume and `u128` notional, with a checked volume limit of `Number.MAX_SAFE_INTEGER` per instrument for JavaScript snapshots. At that limit a further trade fails the run and the UI retains its last published snapshot. A failed batch may have recorded earlier trades internally before the run is retired. VWAP and imbalance use floating-point division at snapshot time, with normal double-precision limits. Before the first trade, volume is zero and other metrics are `null`. A zero denominator also yields `null`. Angular formats the values for display.

`generateAndAccumulate` processes each trade in Rust as it is generated. This keeps the generation hot path in Wasm, uses bounded state per instrument, and avoids serializing individual trades or retaining trade history. `generateBatch` exposes raw data for tests and future comparisons. It uses the same generator and advances prices and RNG state without accumulating its trades. Use a separate producer to inspect a sequence without advancing production state.

## Worker and Angular lifecycle

The dedicated worker loads Wasm once and owns the active producer. Its TypeScript controller owns browser timers and can be tested with fake producers and a fake clock. One recursive timeout generates the configured total number of trades per batch. A separate timeout publishes dirty metrics when due. Normal publications are at least 250 ms apart. They send at most 50 aggregated records, reducing Wasm serialization, worker messages, and Angular rendering while every generated trade contributes to the totals. Initial and reset snapshots, Pause flushes, status acknowledgements, and errors are immediate.

The root `MarketDataService` starts with the app and exposes immutable snapshots and applied settings through readonly Signals. Settings keeps edits in a local form and disables Apply for unchanged values unless the producer is in Error. Pause cancels future generation and flushes unpublished metrics before acknowledging. Resume uses the same producer and waits a full interval for the next batch. Each Apply request sends the complete configuration and a fresh run ID. The worker frees the old producer, starts empty, and acknowledges the new settings with its initial snapshot. The service commits settings on that acknowledgement. Run IDs and timer identity prevent stale commands, events, and callbacks from changing the current run. Route changes keep the same worker and producer. A reload starts with defaults.

The displayed rate is theoretical. It is calculated as batch size × 1,000 / interval in milliseconds, giving 200 updates/s by default and up to 20,000 updates/s at the permitted maximum. Browser timer throttling and processing time can reduce actual throughput. The worker schedules no catch-up batches.

## GitHub Pages

[Repository](https://github.com/AlexZagatskiy/trading-dashboard) · [Live demo](https://alexzagatskiy.github.io/trading-dashboard/)

The workflow runs Rust and Angular unit tests, builds with the Pages base path, publishes the browser output, and copies `index.html` to `404.html` for direct access to `/dashboard` and `/settings`. Angular bundles the dedicated worker and emits a content-hashed Wasm asset. The worker resolves that asset relative to its own module.

To build and inspect the Pages layout locally, run the following. Serve the resulting files under the matching base path with a custom 404 response using the generated fallback.

```sh
npm run build -- --base-href /trading-dashboard/
cp dist/trading-dashboard/browser/index.html dist/trading-dashboard/browser/404.html
ls dist/trading-dashboard/browser/media/market_producer_bg-*.wasm
```
