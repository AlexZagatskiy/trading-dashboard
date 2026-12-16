import type { MarketUpdate, ProducerSettings } from './market-data';

export type ProducerCommand =
  | { type: 'init'; runId: number; settings: ProducerSettings }
  | { type: 'pause' | 'resume' | 'stop'; runId: number };

export interface MarketBatch {
  updates: MarketUpdate[];
  batchNumber: number;
}

export type ProducerEvent =
  | { type: 'ready'; runId: number }
  | ({ type: 'batch'; runId: number } & MarketBatch)
  | { type: 'error'; runId?: number; message: string; phase?: 'init' | 'runtime' };
