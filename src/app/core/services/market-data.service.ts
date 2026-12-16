import { inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import { DEFAULT_PRODUCER_SETTINGS, ProducerStatus } from '../models/market-data';
import { MarketBatch, ProducerCommand, ProducerEvent } from '../models/market-worker-protocol';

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
  private readonly batchState = signal<MarketBatch | null>(null);
  private readonly statusState = signal<ProducerStatus>('initializing');
  private readonly errorState = signal<string | null>(null);
  private worker: MarketWorker | undefined;
  private runId = 0;

  readonly latestBatch = this.batchState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly errorMessage = this.errorState.asReadonly();

  start(): void {
    if (this.worker) {
      return;
    }

    const runId = ++this.runId;
    this.batchState.set(null);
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
      worker.postMessage({ type: 'init', runId, settings: { ...DEFAULT_PRODUCER_SETTINGS } });
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      this.fail(`Could not start the market worker: ${details}`);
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
      case 'batch':
        this.batchState.set({ updates: event.updates, batchNumber: event.batchNumber });
        break;
      case 'error':
        this.fail(event.message);
        break;
    }
  }

  private fail(message: string): void {
    this.terminateWorker();
    this.errorState.set(message);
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
