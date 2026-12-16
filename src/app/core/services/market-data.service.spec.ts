import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { DEFAULT_PRODUCER_SETTINGS, MarketUpdate } from '../models/market-data';
import { ProducerCommand, ProducerEvent } from '../models/market-worker-protocol';
import { MARKET_WORKER_FACTORY, MarketDataService, MarketWorker } from './market-data.service';

class FakeWorker implements MarketWorker {
  onmessage: MarketWorker['onmessage'] = null;
  onerror: MarketWorker['onerror'] = null;
  onmessageerror: MarketWorker['onmessageerror'] = null;
  readonly postMessage = vi.fn<(message: ProducerCommand) => void>();
  readonly terminate = vi.fn();

  emit(event: ProducerEvent): void {
    this.onmessage?.(new MessageEvent<ProducerEvent>('message', { data: event }));
  }
}

const update: MarketUpdate = {
  instrument: 'ALTO',
  priceCents: 10_000,
  tradeQuantity: 1,
  bidCents: 10_000,
  askCents: 10_002,
  bidQuantity: 0,
  askQuantity: 11,
};

describe('MarketDataService', () => {
  let service: MarketDataService;
  let worker: FakeWorker;

  beforeEach(() => {
    worker = new FakeWorker();
    TestBed.configureTestingModule({
      providers: [{ provide: MARKET_WORKER_FACTORY, useValue: () => worker }],
    });
    service = TestBed.inject(MarketDataService);
    service.start();
  });

  it('initializes once and exposes the latest batch after ready', () => {
    service.start();
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'init',
      runId: 1,
      settings: DEFAULT_PRODUCER_SETTINGS,
    });
    expect(service.status()).toBe('initializing');
    expect(service.latestBatch()).toBeNull();

    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 1, updates: [] });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 2, updates: [update] });

    expect(service.status()).toBe('running');
    expect(service.latestBatch()).toEqual({ batchNumber: 2, updates: [update] });
    expect(service.errorMessage()).toBeNull();
  });

  it.each(['init', 'runtime'] as const)('reports a worker %s error', (phase) => {
    if (phase === 'runtime') {
      worker.emit({ type: 'ready', runId: 1 });
    }
    worker.emit({ type: 'error', runId: 1, phase, message: 'Producer failed' });

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toBe('Producer failed');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('reports an uncaught worker error', () => {
    worker.onerror?.(new ErrorEvent('error', { message: 'Worker script failed' }));

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Worker script failed');
  });

  it('reports an unreadable worker message', () => {
    worker.onmessageerror?.(new MessageEvent('messageerror'));

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Could not decode');
  });

  it('increments the run ID on reinitialization and ignores events from the previous run', () => {
    worker.emit({ type: 'error', runId: 1, message: 'First run failed' });
    worker = new FakeWorker();
    service.start();

    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'init',
      runId: 2,
      settings: DEFAULT_PRODUCER_SETTINGS,
    });
    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 99, updates: [update] });
    worker.emit({ type: 'error', runId: 1, message: 'Stale error' });

    expect(service.status()).toBe('initializing');
    expect(service.latestBatch()).toBeNull();
    expect(service.errorMessage()).toBeNull();
    worker.emit({ type: 'ready', runId: 2 });
    expect(service.status()).toBe('running');
  });

  it('terminates the worker when the service is destroyed', () => {
    TestBed.resetTestingModule();

    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});

it('reports when native Web Workers are unavailable', () => {
  vi.stubGlobal('Worker', undefined);
  try {
    const service = TestBed.inject(MarketDataService);
    service.start();

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Web Workers are unavailable');
  } finally {
    vi.unstubAllGlobals();
  }
});
