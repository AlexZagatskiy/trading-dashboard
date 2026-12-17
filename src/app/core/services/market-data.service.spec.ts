import { TestBed } from '@angular/core/testing';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { appConfig } from '../../app.config';
import { DEFAULT_PRODUCER_SETTINGS, type InstrumentMetrics } from '../models/market-data';
import type { ProducerCommand, ProducerEvent } from '../protocols/market-worker-protocol';
import { MARKET_WORKER_FACTORY, MarketDataService, type MarketWorker } from './market-data.service';

class FakeWorker implements MarketWorker {
  onmessage: MarketWorker['onmessage'] = null;
  onerror: MarketWorker['onerror'] = null;
  onmessageerror: MarketWorker['onmessageerror'] = null;
  readonly postMessage = vi.fn<(message: ProducerCommand) => void>();
  readonly terminate = vi.fn();

  emit(event: ProducerEvent): void {
    this.onmessage?.(new MessageEvent('message', { data: event }));
  }
}

function emptyMetrics(count = 5): InstrumentMetrics[] {
  return Array.from({ length: count }, (_, index) => ({
    instrument: index === 0 ? 'ALTO' : `TEST${index + 1}`,
    lastPriceCents: null,
    spreadCents: null,
    volume: 0,
    vwapCents: null,
    imbalance: null,
  }));
}

function tradedMetrics(): InstrumentMetrics[] {
  const snapshot = emptyMetrics();
  Object.assign(snapshot[0], {
    lastPriceCents: 10200,
    spreadCents: 4,
    volume: 40,
    vwapCents: 10150.25,
    imbalance: 0,
  });
  return snapshot;
}

describe('MarketDataService', () => {
  let service: MarketDataService;
  let worker: FakeWorker;
  const createWorker = vi.fn();

  beforeEach(() => {
    worker = new FakeWorker();
    createWorker.mockReset().mockImplementation(() => worker);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [appConfig.providers, { provide: MARKET_WORKER_FACTORY, useValue: createWorker }],
    });
    service = TestBed.inject(MarketDataService);
  });

  afterEach(() => vi.restoreAllMocks());

  function ready(runId = 1, count = 5): void {
    worker.emit({ type: 'ready', runId, metrics: emptyMetrics(count) });
  }

  it('starts the default run at app initialization and uses one root instance', () => {
    expect(TestBed.inject(MarketDataService)).toBe(service);
    service.start();
    expect(createWorker).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'init',
      runId: 1,
      settings: DEFAULT_PRODUCER_SETTINGS,
    });
    expect(service.status()).toBe('initializing');
    ready();
    expect(service.status()).toBe('running');
    expect(service.metrics()).toEqual(emptyMetrics());
    expect(service.producerRunId()).toBe(1);
  });

  it('publishes immutable snapshots and applied settings through readonly signals', () => {
    ready();
    const snapshot = tradedMetrics();
    worker.emit({ type: 'snapshot', runId: 1, metrics: snapshot });
    expect(service.metrics()).toEqual(snapshot);
    expect(service.metrics()).not.toBe(snapshot);
    expect(Object.isFrozen(service.metrics())).toBe(true);
    expect(Object.isFrozen(service.metrics()[0])).toBe(true);
    expect(Object.isFrozen(service.appliedSettings())).toBe(true);
    expect('set' in service.metrics).toBe(false);
  });

  it('flushes while Pause is pending and changes status only after acknowledgements', () => {
    ready();
    service.resume();
    expect(service.isChangingStatus()).toBe(false);
    service.pause();
    service.pause();
    service.resume();
    expect(service.status()).toBe('running');
    expect(service.isChangingStatus()).toBe(true);
    worker.emit({ type: 'snapshot', runId: 1, metrics: tradedMetrics() });
    worker.emit({ type: 'status', runId: 1, status: 'paused' });
    expect(service.status()).toBe('paused');
    expect(service.metrics()).toEqual(tradedMetrics());
    service.pause();
    expect(service.isChangingStatus()).toBe(false);
    worker.emit({ type: 'snapshot', runId: 1, metrics: emptyMetrics() });
    expect(service.metrics()).toEqual(tradedMetrics());

    service.resume();
    service.resume();
    expect(service.status()).toBe('paused');
    worker.emit({ type: 'status', runId: 1, status: 'running' });
    expect(service.status()).toBe('running');
    expect(service.producerRunId()).toBe(1);
    expect(service.metrics()).toEqual(tradedMetrics());
    expect(worker.postMessage.mock.calls.slice(1)).toEqual([
      [{ type: 'pause', runId: 1 }],
      [{ type: 'resume', runId: 1 }],
    ]);
  });

  it('atomically accepts a new configuration and ignores stale snapshots, statuses, and errors', async () => {
    ready();
    worker.emit({ type: 'snapshot', runId: 1, metrics: tradedMetrics() });
    service.pause();
    const oldSnapshot = service.metrics();
    const settings = { instrumentCount: 50, updatesPerBatch: 7, batchInterval: 80 };
    const apply = service.applySettings(settings);
    expect(service.isApplyingSettings()).toBe(true);
    expect(service.isChangingStatus()).toBe(false);
    expect(service.status()).toBe('initializing');
    expect(service.appliedSettings()).toEqual(DEFAULT_PRODUCER_SETTINGS);
    expect(service.metrics()).toBe(oldSnapshot);
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'init', runId: 2, settings });

    worker.emit({ type: 'ready', runId: 1, metrics: emptyMetrics() });
    worker.emit({ type: 'snapshot', runId: 1, metrics: emptyMetrics() });
    worker.emit({ type: 'status', runId: 1, status: 'paused' });
    worker.emit({ type: 'error', runId: 1, message: 'Previous run stopped' });
    expect(service.metrics()).toBe(oldSnapshot);
    expect(service.status()).toBe('initializing');
    expect(service.errorMessage()).toBeNull();

    ready(2, 50);
    await apply;
    expect(service.isApplyingSettings()).toBe(false);
    expect(service.status()).toBe('running');
    expect(service.producerRunId()).toBe(2);
    expect(service.appliedSettings()).toEqual(settings);
    expect(service.metrics()).toEqual(emptyMetrics(50));
    expect(createWorker).toHaveBeenCalledOnce();
  });

  it('rejects invalid settings and creates a fresh run for identical settings', async () => {
    ready();
    for (const invalid of [
      { instrumentCount: 51 },
      { updatesPerBatch: 0 },
      { batchInterval: 2001 },
      { batchInterval: Infinity },
      { updatesPerBatch: NaN },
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
    ready(2);
    await apply;
    expect(service.producerRunId()).toBe(2);
  });

  it('accepts only the newest of two overlapping requests', async () => {
    const first = service.applySettings({ ...DEFAULT_PRODUCER_SETTINGS, instrumentCount: 2 });
    const firstRejected = expect(first).rejects.toThrow('newer producer configuration');
    const second = service.applySettings({ ...DEFAULT_PRODUCER_SETTINGS, instrumentCount: 3 });
    ready(2, 2);
    expect(service.isApplyingSettings()).toBe(true);
    expect(service.producerRunId()).toBe(0);
    ready(3, 3);
    await Promise.all([firstRejected, second]);
    expect(service.metrics()).toHaveLength(3);
    expect(service.appliedSettings().instrumentCount).toBe(3);
  });

  it('retains accepted configuration and metrics after failure and recovers on explicit Apply', async () => {
    ready();
    worker.emit({ type: 'snapshot', runId: 1, metrics: tradedMetrics() });
    const previous = service.metrics();
    const settings = { ...DEFAULT_PRODUCER_SETTINGS, instrumentCount: 12 };
    const apply = service.applySettings(settings);
    worker.emit({ type: 'error', runId: 2, message: 'Could not initialize' });
    await expect(apply).rejects.toThrow('Could not initialize');
    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toBe('Could not initialize');
    expect(service.isApplyingSettings()).toBe(false);
    expect(service.appliedSettings()).toEqual(DEFAULT_PRODUCER_SETTINGS);
    expect(service.metrics()).toBe(previous);
    expect(worker.terminate).not.toHaveBeenCalled();

    const retry = service.applySettings(settings);
    ready(3, 12);
    await retry;
    expect(service.status()).toBe('running');
    expect(service.errorMessage()).toBeNull();
    expect(service.appliedSettings()).toEqual(settings);
    expect(createWorker).toHaveBeenCalledOnce();
  });

  it.each([
    (worker: FakeWorker) => worker.onerror?.(new ErrorEvent('error', { message: 'Script failed' })),
    (worker: FakeWorker) => worker.onmessageerror?.(new MessageEvent('messageerror')),
    (worker: FakeWorker) =>
      worker.onmessage?.(
        new MessageEvent('message', {
          data: { type: 'snapshot', runId: 1, metrics: [{ ...tradedMetrics()[0], volume: NaN }] },
        }),
      ),
  ])(
    'handles transport and payload failures and replaces the worker only on Apply',
    async (fail) => {
      ready();
      const firstWorker = worker;
      const staleHandler = firstWorker.onmessage;
      fail(firstWorker);
      expect(service.status()).toBe('error');
      expect(service.errorMessage()).toBeTruthy();
      expect(firstWorker.terminate).toHaveBeenCalledOnce();
      service.start();
      expect(createWorker).toHaveBeenCalledOnce();

      worker = new FakeWorker();
      const apply = service.applySettings(DEFAULT_PRODUCER_SETTINGS);
      staleHandler?.(
        new MessageEvent('message', { data: { type: 'error', runId: 2, message: 'Stale worker' } }),
      );
      ready(2);
      await apply;
      expect(createWorker).toHaveBeenCalledTimes(2);
      expect(service.status()).toBe('running');
    },
  );

  it('enters Error when a command cannot be posted', () => {
    ready();
    service.pause();
    worker.emit({ type: 'status', runId: 1, status: 'paused' });
    worker.postMessage.mockImplementationOnce(() => {
      throw new Error('Worker is unavailable');
    });
    service.resume();
    expect(service.status()).toBe('error');
    expect(service.isChangingStatus()).toBe(false);
    expect(service.errorMessage()).toBe('Could not resume the market worker.');
  });

  it('preserves one producer and the paused snapshot across actual route changes', async () => {
    const harness = await RouterTestingHarness.create('/settings');
    expect(worker.postMessage).toHaveBeenCalledOnce();
    ready();
    worker.emit({ type: 'snapshot', runId: 1, metrics: tradedMetrics() });
    await harness.navigateByUrl('/dashboard');
    const snapshot = service.metrics();
    service.pause();
    worker.emit({ type: 'status', runId: 1, status: 'paused' });
    await harness.navigateByUrl('/settings');
    await harness.navigateByUrl('/dashboard');
    expect(service.status()).toBe('paused');
    expect(service.metrics()).toBe(snapshot);
    expect(service.producerRunId()).toBe(1);
    expect(createWorker).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  });

  it('rejects pending and subsequent commands, removes handlers, and terminates on destroy', async () => {
    const apply = service.applySettings(DEFAULT_PRODUCER_SETTINGS);
    TestBed.resetTestingModule();
    await expect(apply).rejects.toThrow('service stopped');
    await expect(service.applySettings(DEFAULT_PRODUCER_SETTINGS)).rejects.toThrow(
      'service stopped',
    );
    service.start();
    service.pause();
    service.resume();
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    expect(worker.onmessageerror).toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});

it('reports when native Web Workers are unavailable', () => {
  vi.stubGlobal('Worker', undefined);
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const service = TestBed.inject(MarketDataService);
    service.start();
    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Web Workers are unavailable');
  } finally {
    diagnostic.mockRestore();
    vi.unstubAllGlobals();
  }
});
