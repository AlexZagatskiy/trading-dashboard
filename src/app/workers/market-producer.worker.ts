/// <reference lib="webworker" />

import initWasm, { MarketProducer } from '@wasm/market-producer';
import marketProducerWasmUrl from '@wasm/market-producer/wasm';
import { ProducerController } from './producer-controller';

const worker = self as DedicatedWorkerGlobalScope;
const controller = new ProducerController(
  async () => {
    await initWasm({ module_or_path: new URL(marketProducerWasmUrl, import.meta.url) });
    return (instrumentCount) => {
      const [seed] = crypto.getRandomValues(new BigUint64Array(1));
      return new MarketProducer(instrumentCount, seed);
    };
  },
  (event) => worker.postMessage(event),
);

worker.onmessage = ({ data }: MessageEvent<unknown>) => controller.receive(data);
worker.onmessageerror = () => {
  controller.dispose();
  throw new Error('Could not decode a market worker command.');
};
