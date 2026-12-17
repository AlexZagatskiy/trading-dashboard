import { computed, inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import {
  DEFAULT_PRODUCER_SETTINGS,
  type InstrumentMetrics,
  type ProducerSettings,
  type ProducerStatus,
} from '../models/market-data';
import {
  isProducerEvent,
  messageRunId,
  type ProducerCommand,
  type ProducerEvent,
} from '../protocols/market-worker-protocol';
import { isValidProducerSettings } from '../utils/producer-settings';

interface PendingApply {
  settings: Readonly<ProducerSettings>;
  resolve: () => void;
  reject: (error: Error) => void;
}

export interface MarketWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: ProducerCommand): void;
  terminate(): void;
}

class WorkerUnavailableError extends Error {}

export const MARKET_WORKER_FACTORY = new InjectionToken<() => MarketWorker>(
  'Market producer worker factory',
  {
    providedIn: 'root',
    factory: () => () => {
      if (typeof Worker === 'undefined') {
        throw new WorkerUnavailableError('Web Workers are unavailable in this browser.');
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
  private readonly pendingStatus = signal<'paused' | 'running' | null>(null);
  private readonly statusState = signal<ProducerStatus>('initializing');
  private readonly errorState = signal<string | null>(null);
  private readonly runState = signal(0);
  private readonly metricsState = signal<readonly Readonly<InstrumentMetrics>[]>(Object.freeze([]));
  private worker?: MarketWorker;
  private expectedRunId = 0;
  private destroyed = false;

  readonly appliedSettings = this.settingsState.asReadonly();
  readonly isApplyingSettings = computed(() => this.pendingApply() !== null);
  readonly isChangingStatus = computed(() => this.pendingStatus() !== null);
  readonly status = this.statusState.asReadonly();
  readonly errorMessage = this.errorState.asReadonly();
  readonly producerRunId = this.runState.asReadonly();
  readonly metrics = this.metricsState.asReadonly();

  start(): void {
    if (!this.destroyed && this.expectedRunId === 0) this.beginRun(this.appliedSettings());
  }

  applySettings(settings: Readonly<ProducerSettings>): Promise<void> {
    if (this.destroyed) {
      return Promise.reject(new Error('The market data service stopped.'));
    }
    if (!isValidProducerSettings(settings)) {
      return Promise.reject(new Error('Enter valid producer settings before applying.'));
    }

    return new Promise((resolve, reject) => {
      const requestedSettings = Object.freeze({ ...settings });
      this.rejectApply('A newer producer configuration was requested.');
      this.pendingApply.set({ settings: requestedSettings, resolve, reject });
      this.beginRun(requestedSettings);
    });
  }

  pause(): void {
    this.changeStatus('pause');
  }

  resume(): void {
    this.changeStatus('resume');
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.terminateWorker();
    this.pendingStatus.set(null);
    this.rejectApply('The market data service stopped.');
  }

  private beginRun(settings: Readonly<ProducerSettings>): void {
    const runId = ++this.expectedRunId;
    this.statusState.set('initializing');
    this.errorState.set(null);
    this.pendingStatus.set(null);

    try {
      const worker = (this.worker ??= this.connectWorker());
      worker.postMessage({ type: 'init', runId, settings });
    } catch (error) {
      this.failWorker(
        error instanceof WorkerUnavailableError
          ? error.message
          : 'Could not start the market worker.',
        error,
      );
    }
  }

  private connectWorker(): MarketWorker {
    const worker = this.createWorker();
    worker.onmessage = ({ data }) => {
      if (this.worker !== worker || this.status() === 'error') return;
      const runId = messageRunId(data);
      if (runId !== undefined && runId !== this.expectedRunId) return;

      if (isProducerEvent(data)) {
        this.handleEvent(data);
      } else {
        this.failWorker('Received an invalid message from the market worker.', data);
      }
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      event.preventDefault();
      this.failWorker('The market worker stopped unexpectedly.', event.error ?? event.message);
    };
    worker.onmessageerror = () => {
      if (this.worker === worker) {
        this.failWorker('Could not decode a message from the market worker.');
      }
    };
    return worker;
  }

  private handleEvent(event: ProducerEvent): void {
    switch (event.type) {
      case 'ready': {
        if (this.status() !== 'initializing') return;
        const pending = this.pendingApply();
        const settings = pending?.settings ?? this.appliedSettings();
        if (
          event.metrics.length !== settings.instrumentCount ||
          event.metrics.some(
            (row) =>
              row.volume !== 0 ||
              row.lastPriceCents !== null ||
              row.spreadCents !== null ||
              row.vwapCents !== null ||
              row.imbalance !== null,
          )
        ) {
          this.failWorker('The market worker returned an invalid initial snapshot.');
          return;
        }

        this.publishMetrics(event.metrics);
        this.runState.set(event.runId);
        this.settingsState.set(settings);
        this.statusState.set('running');
        this.pendingApply.set(null);
        pending?.resolve();
        break;
      }
      case 'snapshot': {
        if (this.status() !== 'running') return;
        const previous = this.metrics();
        if (
          previous.length !== event.metrics.length ||
          event.metrics.some((row, index) => row.instrument !== previous[index].instrument)
        ) {
          this.failWorker('The market worker returned an unexpected instrument set.');
          return;
        }
        this.publishMetrics(event.metrics);
        break;
      }
      case 'status':
        if (this.pendingStatus() === event.status) {
          this.statusState.set(event.status);
          this.pendingStatus.set(null);
        }
        break;
      case 'error':
        this.fail(event.message || 'The market data producer stopped unexpectedly.');
        break;
    }
  }

  private publishMetrics(metrics: InstrumentMetrics[]): void {
    this.metricsState.set(Object.freeze(metrics.map((row) => Object.freeze({ ...row }))));
  }

  private changeStatus(command: 'pause' | 'resume'): void {
    const isPause = command === 'pause';
    const from = isPause ? 'running' : 'paused';
    const to = isPause ? 'paused' : 'running';

    if (!this.worker || this.status() !== from || this.pendingStatus()) return;

    this.pendingStatus.set(to);
    try {
      this.worker.postMessage({ type: command, runId: this.expectedRunId });
    } catch (error) {
      this.failWorker(`Could not ${command} the market worker.`, error);
    }
  }

  private rejectApply(message: string): void {
    const pending = this.pendingApply();
    this.pendingApply.set(null);
    pending?.reject(new Error(message));
  }

  private fail(message: string): void {
    this.errorState.set(message);
    this.statusState.set('error');
    this.pendingStatus.set(null);
    this.rejectApply(message);
  }

  private failWorker(message: string, diagnostic?: unknown): void {
    if (diagnostic !== undefined) console.error(message, diagnostic);
    this.terminateWorker();
    this.fail(message);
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
