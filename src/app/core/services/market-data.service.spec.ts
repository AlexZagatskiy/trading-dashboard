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

  it('supplies a default message when the worker reports an error without details', () => {
    worker.emit({ type: 'error', runId: 1, message: '' });

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toBe('The market data producer stopped unexpectedly.');
  });

  it('exposes configured instruments before any trades and retains the latest prices across batches', () => {
    expect(service.appliedSettings()).toEqual(DEFAULT_PRODUCER_SETTINGS);
    expect(service.metrics()).toHaveLength(DEFAULT_PRODUCER_SETTINGS.instrumentCount);
    expect(service.metrics()[0]).toEqual({
      instrument: 'ALTO',
      lastPriceCents: null,
      spreadCents: null,
      volume: 0,
      vwapCents: null,
      imbalance: null,
    });

    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 1, updates: [update] });
    worker.emit({
      type: 'batch',
      runId: 1,
      batchNumber: 2,
      updates: [{ ...update, instrument: 'BRIO', priceCents: 0 }],
    });
    expect(service.metrics()[0]).toMatchObject({ lastPriceCents: 10_000, volume: null });
    expect(service.metrics()[1]).toMatchObject({ lastPriceCents: 0, volume: null });
    expect(service.metrics()[2]).toMatchObject({ lastPriceCents: null, volume: 0 });
  });

  it('pauses and resumes the same run and retains the snapshot during an error', () => {
    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 1, updates: [update] });
    const snapshot = service.metrics();
    service.pause();
    service.pause();
    worker.emit({
      type: 'batch',
      runId: 1,
      batchNumber: 2,
      updates: [{ ...update, priceCents: 1 }],
    });
    expect(service.status()).toBe('paused');
    expect(service.metrics()).toBe(snapshot);
    expect(service.latestBatch()?.batchNumber).toBe(1);
    service.resume();
    expect(service.status()).toBe('running');
    expect(service.producerRunId()).toBe(1);
    expect(worker.postMessage.mock.calls.slice(1)).toEqual([
      [{ type: 'pause', runId: 1 }],
      [{ type: 'resume', runId: 1 }],
    ]);

    worker.emit({ type: 'error', runId: 1, message: 'Feed disconnected' });
    expect(service.status()).toBe('error');
    expect(service.metrics()).toBe(snapshot);
  });

  it('reports an uncaught worker error', () => {
    worker.onerror?.(new ErrorEvent('error', { message: 'Worker script failed' }));

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Worker script failed');
  });

  it('keeps the error status when sending the resume command fails', () => {
    worker.emit({ type: 'ready', runId: 1 });
    service.pause();
    worker.postMessage.mockImplementationOnce(() => {
      throw new Error('Worker is unavailable');
    });

    service.resume();

    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toBe(
      'Could not resume the market worker: Worker is unavailable',
    );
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
    expect(service.producerRunId()).toBe(2);
    worker.emit({ type: 'ready', runId: 2 });
    expect(service.status()).toBe('running');
  });

  it('terminates the worker when the service is destroyed', () => {
    TestBed.resetTestingModule();

    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('accepts a complete configuration on ready and discards results from the previous run', async () => {
    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 1, updates: [update] });
    const previousMetrics = service.metrics();
    service.pause();
    const settings = { instrumentCount: 50, updatesPerBatch: 7, batchInterval: 80 };

    const apply = service.applySettings(settings);
    expect(service.isApplyingSettings()).toBe(true);
    expect(service.status()).toBe('initializing');
    expect(service.appliedSettings()).toEqual(DEFAULT_PRODUCER_SETTINGS);
    expect(service.metrics()).toBe(previousMetrics);
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'init', runId: 2, settings });
    expect(worker.terminate).not.toHaveBeenCalled();
    await expect(service.applySettings(settings)).rejects.toThrow('already being applied');
    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'error', runId: 1, message: 'Previous run stopped' });
    expect(service.isApplyingSettings()).toBe(true);

    worker.emit({ type: 'ready', runId: 2 });
    await apply;

    expect(service.isApplyingSettings()).toBe(false);
    expect(service.status()).toBe('running');
    expect(service.producerRunId()).toBe(2);
    expect(service.appliedSettings()).toEqual(settings);
    expect(service.latestBatch()).toBeNull();
    expect(service.metrics()).toHaveLength(50);
    expect(
      service
        .metrics()
        .every(({ lastPriceCents, volume }) => lastPriceCents === null && volume === 0),
    ).toBe(true);

    worker.emit({ type: 'batch', runId: 1, batchNumber: 9, updates: [update] });
    expect(service.latestBatch()).toBeNull();
    worker.emit({ type: 'batch', runId: 2, batchNumber: 1, updates: [update] });
    expect(service.metrics()[0].lastPriceCents).toBe(update.priceCents);
  });

  it('validates at the service boundary and accepts identical settings as a new run', async () => {
    worker.emit({ type: 'ready', runId: 1 });
    for (const invalid of [
      { instrumentCount: 51 },
      { updatesPerBatch: 0 },
      { batchInterval: 2001 },
      { batchInterval: Infinity },
      { instrumentCount: 3.5 },
    ]) {
      await expect(
        service.applySettings({ ...DEFAULT_PRODUCER_SETTINGS, ...invalid }),
      ).rejects.toThrow('valid producer settings');
    }
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(service.status()).toBe('running');

    const apply = service.applySettings(DEFAULT_PRODUCER_SETTINGS);
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      type: 'init',
      runId: 2,
      settings: DEFAULT_PRODUCER_SETTINGS,
    });
    worker.emit({ type: 'ready', runId: 2 });
    await apply;
    expect(service.producerRunId()).toBe(2);
  });

  it('keeps the previous baseline when a new run fails to initialize and allows retry', async () => {
    worker.emit({ type: 'ready', runId: 1 });
    worker.emit({ type: 'batch', runId: 1, batchNumber: 1, updates: [update] });
    const previousMetrics = service.metrics();
    const settings = { ...DEFAULT_PRODUCER_SETTINGS, instrumentCount: 12 };
    const apply = service.applySettings(settings);
    worker.emit({ type: 'error', runId: 2, phase: 'init', message: 'Could not initialize' });
    await expect(apply).rejects.toThrow('Could not initialize');

    expect(service.status()).toBe('error');
    expect(service.isApplyingSettings()).toBe(false);
    expect(service.appliedSettings()).toEqual(DEFAULT_PRODUCER_SETTINGS);
    expect(service.metrics()).toBe(previousMetrics);
    worker = new FakeWorker();
    const retry = service.applySettings(settings);
    worker.emit({ type: 'ready', runId: 3 });
    await retry;
    expect(service.appliedSettings()).toEqual(settings);
    expect(service.metrics()).toHaveLength(12);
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
