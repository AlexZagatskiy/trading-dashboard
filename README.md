# Trading dashboard

The dashboard displays live prices from the deterministic Rust/Wasm feed. Settings configures the instrument count, batch size, and interval.

## 1. First run after cloning

Have Node.js 24.21.0, npm 12.2.0, Rust 1.100.1 with the `wasm32-unknown-unknown` target, and [wasm-pack 0.15.1](https://github.com/wasm-bindgen/wasm-pack/releases/tag/v0.15.1) on your PATH. Rust builds also need a native linker, such as the Xcode Command Line Tools on macOS. If you just installed [rustup](https://rustup.rs/) and `cargo` is missing, open a new terminal or run `. "$HOME/.cargo/env"`.

From the repository root, run these commands.

```sh
npm ci
npm start
```

Open [localhost:4200](http://localhost:4200). Rustup reads `rust-toolchain.toml` to install the pinned toolchain and Wasm target. The first Wasm build downloads tooling including `wasm-opt` and may need network access.

## 2. Daily development

```sh
npm start
```

Run `npm ci` after pulling changes to `package-lock.json`. Angular reloads frontend edits. After editing Rust, restart `npm start` to rebuild Wasm. `npm run wasm:build` also rebuilds it on demand. Startup, production builds, and Angular tests run that step automatically.

## Checks

```sh
npm test -- --watch=false
npm run test:rust
npm run lint
npm run format:check
```

## Production smoke test

```sh
npm run build
ls dist/trading-dashboard/browser/media/market_producer_bg-*.wasm
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist/trading-dashboard/browser
```

In another terminal, send a HEAD request for the emitted Wasm file and check for HTTP 200 and `Content-Type: application/wasm`.

```sh
wasm_file=$(basename dist/trading-dashboard/browser/media/market_producer_bg-*.wasm)
curl -I "http://127.0.0.1:4173/media/$wasm_file"
```

Open [localhost:4173](http://127.0.0.1:4173/). Check that `/` redirects to `/dashboard`, the status reaches Running, and prices update. Pause the feed, edit Settings, and go back to confirm that the feed stays paused with the same prices. Return to Settings, edit the configuration, and apply to confirm that a fresh run starts and the dashboard shows the new instrument count. Direct route URLs on a static host require an SPA fallback to `index.html`.

## Architecture

The standalone Angular app starts one injectable Web Worker at startup. The worker imports wasm-pack's `web` bindings from the generated `wasm/market-producer/pkg/` directory via a TypeScript alias. Angular emits the imported Wasm binary as a file with a content hash in production builds. The worker resolves the emitted URL relative to its own module. A thin Wasm wrapper serializes native-testable Rust batches to JavaScript objects with `u32` numeric fields. The service keeps the latest batch in Signals and discards stale `runId` messages. Routing leaves the worker running.

The root service also exposes `metrics`, `appliedSettings`, and `producerRunId` signals and `pause()` and `resume()` commands. Pause stops the current worker interval. Resume continues with the same Wasm producer and batch sequence. The dashboard reads snapshots through the existing `InstrumentMetrics` contract, and the compact table uses the run ID to clear row expansion on restart.

Settings owns a reactive draft. Each slider uses the same form control as its numeric input and holds its last valid position during invalid edits. Reset restores the draft defaults. The router asks for confirmation before leaving Settings with unapplied changes, and confirming discards the draft. The Settings page disables Apply for a valid draft that matches the applied configuration.

`MarketDataService.applySettings(settings)` validates the complete configuration and sends an initialization command for a new run to the existing worker. `isApplyingSettings` tracks acceptance. The service commits the configuration and clears the old snapshot on the new run's ready event. If initialization fails, the previous configuration and snapshot remain available, the producer reports Error, and the service can retry. The service also accepts a valid identical configuration as a new run.

The proof of concept emits raw trades for up to 50 instruments from the same static catalog. The service fills last prices directly and uses that catalog to show the configured rows before trades arrive. Spread, VWAP, and imbalance are unavailable with this feed. Volume starts at zero and becomes unavailable (`null` in the metrics contract) once trades arrive because the feed does not supply an aggregate.

## Pinned versions

- Node.js 24.21.0, npm 12.2.0, Angular 22.3.3, Angular CLI and Build 22.3.1, TypeScript 6.0.3, RxJS 7.8.2, tslib 2.9.1
- Tailwind CSS and its PostCSS plugin 4.3.5, PostCSS 8.5.35, Sass 1.108.2
- Rust 1.100.1, wasm-pack 0.15.1, wasm-bindgen 0.2.130, serde 1.0.230, serde-wasm-bindgen 0.6.5
- Vitest 5.1.2, jsdom 31.3.0, Prettier 3.10.3, ESLint 10.17.0, ESLint JS config 10.0.1, Angular ESLint 22.8.0, typescript-eslint 8.76.0
