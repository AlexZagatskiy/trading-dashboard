export interface ProducerSettings {
  instrumentCount: number;
  updatesPerBatch: number;
  batchInterval: number;
}

export const DEFAULT_PRODUCER_SETTINGS: Readonly<ProducerSettings> = Object.freeze({
  instrumentCount: 5,
  updatesPerBatch: 100,
  batchInterval: 500,
});

export interface MarketUpdate {
  instrument: string;
  priceCents: number;
  tradeQuantity: number;
  bidCents: number;
  askCents: number;
  bidQuantity: number;
  askQuantity: number;
}

export interface InstrumentMetrics {
  instrument: string;
  lastPriceCents: number | null;
  spreadCents: number | null;
  volume: number;
  // Fractional cents are rounded only for presentation.
  vwapCents: number | null;
  imbalance: number | null;
}

export type ProducerStatus = 'initializing' | 'running' | 'paused' | 'error';
