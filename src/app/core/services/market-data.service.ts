import { inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import {
  DEFAULT_PRODUCER_SETTINGS,
  InstrumentMetrics,
  ProducerStatus,
} from '../models/market-data';
import { MarketBatch, ProducerCommand, ProducerEvent } from '../models/market-worker-protocol';
import instrumentCatalog from '../models/mock-instruments.txt';

const instruments = instrumentCatalog.trim().split(/\r?\n/);

function initialMetrics(instrumentCount: number): InstrumentMetrics[] {
  return instruments.slice(0, instrumentCount).map((instrument) => ({
    instrument,
    lastPriceCents: null,
    spreadCents: null,
    volume: 0,
    vwapCents: null,
    imbalance: null,
  }));
}

export interface MarketWorker {
  onmessage: ((event: MessageEvent<ProducerEvent>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: ProducerCommand): void;
  terminate(): void;
}

export const MARKET_WORKER_FACTORY = new InjectionToken<() => MarketWorker>(
  'Market producer worker factory',
  {
    providedIn: 'root',
    factory: () => () => {
      if (typeof Worker === 'undefined') {
        throw new Error('Web Workers are unavailable in this browser.');
      }

      return new Worker(new URL('../../workers/market-producer.worker', import.meta.url), {
        type: 'module',
      });
    },
  },
);

@Injectable({ providedIn: 'root' })
export class MarketDataService implements OnDestroy {
  private readonly createWorker = inject(MARKET_WORKER_FACTORY);
  readonly appliedSettings = signal(DEFAULT_PRODUCER_SETTINGS).asReadonly();

  private readonly batchState = signal<MarketBatch | null>(null);
  private readonly statusState = signal<ProducerStatus>('initializing');
  private readonly errorState = signal<string | null>(null);
  private readonly runState = signal(0);
  private readonly metricsState = signal<readonly InstrumentMetrics[]>(
    initialMetrics(this.appliedSettings().instrumentCount),
  );
  private worker: MarketWorker | undefined;

  readonly latestBatch = this.batchState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly errorMessage = this.errorState.asReadonly();
  readonly producerRunId = this.runState.asReadonly();
  readonly metrics = this.metricsState.asReadonly();

  start(): void {
    if (this.worker) {
      return;
    }

    const runId = this.runState() + 1;
    const settings = this.appliedSettings();
    this.runState.set(runId);
    this.batchState.set(null);
    this.metricsState.set(initialMetrics(settings.instrumentCount));
    this.statusState.set('initializing');
    this.errorState.set(null);

    try {
      const worker = this.createWorker();
      this.worker = worker;
      worker.onmessage = ({ data }) => {
        const matchesRun =
          data.runId === runId || (data.type === 'error' && data.runId === undefined);
        if (this.worker === worker && matchesRun) {
          this.handleEvent(data);
        }
      };
      worker.onerror = (event) => {
        if (this.worker === worker) {
          this.fail(`Market worker failed: ${event.message || 'unknown worker error'}`);
        }
      };
      worker.onmessageerror = () => {
        if (this.worker === worker) {
          this.fail('Could not decode a message from the market worker.');
        }
      };
      worker.postMessage({ type: 'init', runId, settings: { ...settings } });
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      this.fail(`Could not start the market worker: ${details}`);
    }
  }

  pause(): void {
    if (this.status() === 'running' && this.sendWorkerCommand('pause')) {
      this.statusState.set('paused');
    }
  }

  resume(): void {
    if (this.status() === 'paused' && this.sendWorkerCommand('resume')) {
      this.statusState.set('running');
    }
  }

  ngOnDestroy(): void {
    this.terminateWorker();
  }

  private handleEvent(event: ProducerEvent): void {
    switch (event.type) {
      case 'ready':
        this.statusState.set('running');
        break;
      case 'batch': {
        if (this.status() !== 'running') {
          break;
        }
        this.batchState.set({ updates: event.updates, batchNumber: event.batchNumber });
        if (event.updates.length) {
          // The proof of concept publishes raw trades. Only the last price is available directly.
          const lastPrices = new Map(
            event.updates.map(({ instrument, priceCents }) => [instrument, priceCents]),
          );
          this.metricsState.update((snapshot) =>
            snapshot.map((metrics) => {
              const lastPriceCents = lastPrices.get(metrics.instrument);
              return lastPriceCents === undefined
                ? metrics
                : { ...metrics, lastPriceCents, volume: null };
            }),
          );
        }
        break;
      }
      case 'error':
        this.fail(event.message);
        break;
    }
  }

  private sendWorkerCommand(command: 'pause' | 'resume'): boolean {
    if (!this.worker) {
      return false;
    }

    try {
      this.worker.postMessage({ type: command, runId: this.producerRunId() });
      return true;
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      this.fail(`Could not ${command} the market worker: ${details}`);
      return false;
    }
  }

  private fail(message: string): void {
    this.terminateWorker();
    this.errorState.set(message || 'The market data producer stopped unexpectedly.');
    this.statusState.set('error');
  }

  private terminateWorker(): void {
    const worker = this.worker;
    this.worker = undefined;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
  }
}
