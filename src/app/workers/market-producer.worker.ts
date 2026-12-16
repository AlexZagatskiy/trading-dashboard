/// <reference lib="webworker" />

import initWasm, { MarketProducer } from '@wasm/market-producer';
import marketProducerWasmUrl from '@wasm/market-producer/wasm';
import type { MarketUpdate } from '../core/models/market-data';
import type { ProducerCommand, ProducerEvent } from '../core/models/market-worker-protocol';

interface Run {
  runId: number;
  producer?: MarketProducer;
  timer?: number;
}

const worker = self as DedicatedWorkerGlobalScope;
let activeRun: Run | undefined;
let wasmReady: ReturnType<typeof initWasm> | undefined;

worker.onmessage = ({ data }: MessageEvent<ProducerCommand>) => {
  switch (data.type) {
    case 'init':
      void start(data);
      break;
    case 'stop':
      if (data.runId === activeRun?.runId) {
        releaseRun();
      }
      break;
  }
};

async function start({ runId, settings }: Extract<ProducerCommand, { type: 'init' }>) {
  releaseRun();
  const run: Run = { runId };
  activeRun = run;
  const { instrumentCount, updatesPerBatch, batchInterval } = settings;

  let initStep = 'Invalid producer settings';
  try {
    if (!Number.isInteger(instrumentCount) || instrumentCount < 1 || instrumentCount > 10) {
      throw new Error('Instrument count must be an integer between 1 and 10.');
    }
    if (!Number.isInteger(updatesPerBatch) || updatesPerBatch < 0 || updatesPerBatch > 0xffffffff) {
      throw new Error('Updates per batch must be an unsigned 32-bit integer.');
    }
    if (!Number.isInteger(batchInterval) || batchInterval < 1 || batchInterval > 0x7fffffff) {
      throw new Error('Batch interval must be a positive 32-bit integer in milliseconds.');
    }

    initStep = 'Could not load market producer Wasm';
    wasmReady ??= initWasm({
      module_or_path: new URL(marketProducerWasmUrl, import.meta.url),
    }).catch((error: unknown) => {
      wasmReady = undefined;
      throw error;
    });
    await wasmReady;
    if (activeRun !== run) {
      return;
    }

    initStep = 'Could not construct the market producer';
    const producer = new MarketProducer(instrumentCount);
    run.producer = producer;

    let batchNumber = 0;
    run.timer = worker.setInterval(() => {
      try {
        const updates = producer.generateBatch(updatesPerBatch) as MarketUpdate[];
        post({ type: 'batch', runId, updates, batchNumber: ++batchNumber });
      } catch (error) {
        reportError(run, 'runtime', 'Could not generate a market batch', error);
      }
    }, batchInterval);
    post({ type: 'ready', runId });
  } catch (error) {
    reportError(run, 'init', initStep, error);
  }
}

function releaseRun(): void {
  if (activeRun) {
    const { timer, producer } = activeRun;
    activeRun = undefined;
    worker.clearInterval(timer);
    producer?.free();
  }
}

function reportError(run: Run, phase: 'init' | 'runtime', context: string, error: unknown): void {
  if (activeRun === run) {
    const details = error instanceof Error ? error.message : String(error);
    try {
      releaseRun();
    } catch {
      // A Wasm trap can prevent free(). Terminating the worker releases its Wasm memory.
    }
    post({ type: 'error', runId: run.runId, phase, message: `${context}: ${details}` });
  }
}

function post(event: ProducerEvent): void {
  worker.postMessage(event);
}
