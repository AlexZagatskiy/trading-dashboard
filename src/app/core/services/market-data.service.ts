import { computed, inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import {
  DEFAULT_PRODUCER_SETTINGS,
  InstrumentMetrics,
  ProducerSettings,
  ProducerStatus,
} from '../models/market-data';
import { MarketBatch, ProducerCommand, ProducerEvent } from '../models/market-worker-protocol';
import instrumentCatalog from '../models/mock-instruments.txt';
import { isValidProducerSettings } from '../models/producer-settings';

const instruments = instrumentCatalog.trim().split(/\r?\n/);

interface PendingApply {
  settings: Readonly<ProducerSettings>;
  resolve: () => void;
  reject: (error: Error) => void;
}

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
  private readonly settingsState = signal(DEFAULT_PRODUCER_SETTINGS);
  private readonly pendingApply = signal<PendingApply | null>(null);
  private readonly batchState = signal<MarketBatch | null>(null);
  private readonly statusState = signal<ProducerStatus>('initializing');
  private readonly errorState = signal<string | null>(null);
  private readonly runState = signal(0);
  private readonly metricsState = signal<readonly InstrumentMetrics[]>(
    initialMetrics(this.settingsState().instrumentCount),
  );
  private worker: MarketWorker | undefined;
  private activeRunId = 0;

  readonly appliedSettings = this.settingsState.asReadonly();
  readonly isApplyingSettings = computed(() => this.pendingApply() !== null);
  readonly latestBatch = this.batchState.asReadonly();
  readonly status = this.statusState.asReadonly();
  readonly errorMessage = this.errorState.asReadonly();
  readonly producerRunId = this.runState.asReadonly();
  readonly metrics = this.metricsState.asReadonly();

  start(): void {
    if (this.worker) {
      return;
    }

    const settings = this.appliedSettings();
    this.resetMetrics(settings, this.activeRunId + 1);
    this.beginRun(settings);
  }

  applySettings(settings: Readonly<ProducerSettings>): Promise<void> {
    if (this.pendingApply()) {
      return Promise.reject(new Error('Producer settings are already being applied.'));
    }
    if (!isValidProducerSettings(settings)) {
      return Promise.reject(new Error('Enter valid producer settings before applying.'));
    }

    return new Promise((resolve, reject) => {
      const requestedSettings = { ...settings };
      this.pendingApply.set({ settings: requestedSettings, resolve, reject });
      this.beginRun(requestedSettings);
    });
  }

  private beginRun(settings: Readonly<ProducerSettings>): void {
    const runId = ++this.activeRunId;
    this.statusState.set('initializing');
    this.errorState.set(null);

    try {
      const worker = (this.worker ??= this.connectWorker());
      worker.postMessage({ type: 'init', runId, settings: { ...settings } });
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      this.fail(`Could not start the market worker: ${details}`);
    }
  }

  private connectWorker(): MarketWorker {
    const worker = this.createWorker();
    worker.onmessage = ({ data }) => {
      const matchesRun =
        data.runId === this.activeRunId || (data.type === 'error' && data.runId === undefined);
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
    return worker;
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
    this.pendingApply()?.reject(new Error('The market data service stopped.'));
    this.pendingApply.set(null);
  }

  private handleEvent(event: ProducerEvent): void {
    switch (event.type) {
      case 'ready': {
        const pending = this.pendingApply();
        if (pending) {
          this.settingsState.set(pending.settings);
          this.resetMetrics(pending.settings, event.runId);
          this.pendingApply.set(null);
          pending.resolve();
        }
        this.statusState.set('running');
        break;
      }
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

  private resetMetrics(settings: Readonly<ProducerSettings>, runId: number): void {
    this.runState.set(runId);
    this.batchState.set(null);
    this.metricsState.set(initialMetrics(settings.instrumentCount));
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
    const error = message || 'The market data producer stopped unexpectedly.';
    this.errorState.set(error);
    this.statusState.set('error');
    this.pendingApply()?.reject(new Error(error));
    this.pendingApply.set(null);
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
