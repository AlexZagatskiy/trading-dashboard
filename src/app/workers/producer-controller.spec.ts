import { vi } from 'vitest';
import { DEFAULT_PRODUCER_SETTINGS, type InstrumentMetrics } from '../core/models/market-data';
import type { ProducerEvent } from '../core/protocols/market-worker-protocol';
import { ProducerController } from './producer-controller';

class FakeProducer {
  private volume = 0;
  readonly generateAndAccumulate = vi.fn((size: number) => {
    this.volume += size;
  });
  readonly getMetrics = vi.fn((): InstrumentMetrics[] =>
    Array.from({ length: this.count }, (_, index) => {
      const volume = index === 0 ? this.volume : 0;
      return {
        instrument: `TEST${index + 1}`,
        lastPriceCents: volume ? 10000 : null,
        spreadCents: volume ? 2 : null,
        volume,
        vwapCents: volume ? 10000 : null,
        imbalance: volume ? 0 : null,
      };
    }),
  );
  readonly free = vi.fn();

  constructor(readonly count: number) {}
}

function pendingWasm<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('ProducerController', () => {
  const fast = { instrumentCount: 50, updatesPerBatch: 1000, batchInterval: 50 };
  let controller: ProducerController;
  const create = vi.fn((count: number) => new FakeProducer(count));
  const initialize = vi.fn(async () => create);
  const post = vi.fn<(event: ProducerEvent) => void>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    create.mockClear();
    initialize.mockReset().mockResolvedValue(create);
    post.mockClear();
    controller = new ProducerController(initialize, post);
  });

  afterEach(() => {
    controller.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function start(runId = 1, settings = DEFAULT_PRODUCER_SETTINGS): Promise<FakeProducer> {
    controller.receive({ type: 'init', runId, settings });
    await vi.advanceTimersByTimeAsync(0);
    return create.mock.results.at(-1)!.value;
  }

  function events<T extends ProducerEvent['type']>(type: T) {
    return post.mock.calls
      .map(([event]) => event)
      .filter((event): event is Extract<ProducerEvent, { type: T }> => event.type === type);
  }

  it('loads Wasm once, publishes initial empty rows, and schedules one batch per interval', async () => {
    const producer = await start();
    expect(initialize).toHaveBeenCalledOnce();
    expect(events('ready')[0].metrics).toHaveLength(5);
    expect(
      events('ready')[0].metrics.every((row) => row.volume === 0 && row.vwapCents === null),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    controller.receive({ type: 'resume', runId: 1 });
    vi.advanceTimersByTime(499);
    expect(producer.generateAndAccumulate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(producer.generateAndAccumulate).toHaveBeenCalledExactlyOnceWith(100);
    vi.advanceTimersByTime(500);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('coalesces at most four snapshots per second without delaying or dropping batches', async () => {
    const producer = await start(1, fast);
    vi.advanceTimersByTime(249);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(4);
    expect(producer.getMetrics).toHaveBeenCalledOnce();
    expect(events('snapshot')).toHaveLength(0);

    vi.advanceTimersByTime(750);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(19);
    expect(events('snapshot')).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(events('snapshot')).toHaveLength(4);
    vi.advanceTimersByTime(250);
    expect(events('snapshot')[4].metrics[0].volume).toBeGreaterThanOrEqual(24_000);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(25);
    expect(producer.getMetrics).toHaveBeenCalledTimes(6);
  });

  it('publishes a pending batch at its deadline between generation callbacks', async () => {
    const producer = await start(1, { ...fast, batchInterval: 180 });
    vi.advanceTimersByTime(249);
    expect(producer.generateAndAccumulate).toHaveBeenCalledOnce();
    expect(events('snapshot')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(events('snapshot')[0].metrics[0].volume).toBe(1000);
    vi.advanceTimersByTime(109);
    expect(events('snapshot')).toHaveLength(1);
  });

  it('flushes on Pause and resumes the same state after a full interval with no catch-up', async () => {
    const producer = await start(1, fast);
    vi.advanceTimersByTime(120);
    controller.receive({ type: 'pause', runId: 1 });
    controller.receive({ type: 'pause', runId: 1 });
    expect(post.mock.calls.slice(-2).map(([event]) => event.type)).toEqual(['snapshot', 'status']);
    expect(events('snapshot')[0].metrics[0].volume).toBe(2000);
    expect(events('status')).toEqual([{ type: 'status', runId: 1, status: 'paused' }]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(2);
    expect(producer.free).not.toHaveBeenCalled();

    controller.receive({ type: 'resume', runId: 1 });
    controller.receive({ type: 'resume', runId: 1 });
    expect(events('status').at(-1)).toEqual({ type: 'status', runId: 1, status: 'running' });
    expect(create).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(49);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(3);
    expect(events('snapshot').at(-1)?.metrics[0].volume).toBe(3000);
    controller.receive({ type: 'pause', runId: 1 });
    expect(events('snapshot')).toHaveLength(2);
  });

  it('replaces active and paused runs, resets metrics immediately, and accepts identical settings', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const first = await start(1, fast);
    const firstGeneration = timers.mock.calls[0][0] as () => void;
    vi.advanceTimersByTime(50);
    const snapshot = timers.mock.calls.find(([, delay]) => delay === 200)![0] as () => void;

    const revised = { instrumentCount: 3, updatesPerBatch: 7, batchInterval: 80 };
    const second = await start(2, revised);
    expect(first.free).toHaveBeenCalledOnce();
    expect(events('ready').at(-1)?.metrics).toHaveLength(3);
    expect(events('ready').at(-1)?.metrics[0].volume).toBe(0);
    expect(vi.getTimerCount()).toBe(1);
    controller.receive({ type: 'pause', runId: 1 });
    controller.receive({ type: 'resume', runId: 1 });
    firstGeneration();
    snapshot();
    expect(events('snapshot')).toHaveLength(0);
    expect(first.generateAndAccumulate).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(79);
    expect(second.generateAndAccumulate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second.generateAndAccumulate).toHaveBeenCalledExactlyOnceWith(7);
    controller.receive({ type: 'pause', runId: 2 });

    const third = await start(3, revised);
    expect(second.free).toHaveBeenCalledOnce();
    expect(events('ready').map((event) => event.runId)).toEqual([1, 2, 3]);
    expect(events('ready').at(-1)?.metrics[0].volume).toBe(0);
    vi.advanceTimersByTime(80);
    expect(third.generateAndAccumulate).toHaveBeenCalledExactlyOnceWith(7);
    expect(initialize).toHaveBeenCalledOnce();
  });

  it('ignores canceled callbacks even after resuming the same run', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const producer = await start(1, fast);
    vi.advanceTimersByTime(50);
    const canceled = timers.mock.calls.slice(-2).map(([callback]) => callback as () => void);
    controller.receive({ type: 'pause', runId: 1 });
    controller.receive({ type: 'resume', runId: 1 });
    canceled.forEach((callback) => callback());
    expect(producer.generateAndAccumulate).toHaveBeenCalledOnce();
    expect(events('snapshot')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('validates settings before replacing a run and ignores malformed or obsolete commands', async () => {
    const producer = await start();
    controller.receive(null);
    controller.receive({ type: 'unrecognized', runId: 2 });
    controller.receive({ type: 'init', runId: 2, settings: null });
    controller.receive({ type: 'init', runId: 1, settings: fast });
    expect(events('error')).toEqual([
      { type: 'error', runId: 2, message: 'Invalid producer settings.' },
    ]);
    expect(producer.free).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500);
    expect(producer.generateAndAccumulate).toHaveBeenCalledExactlyOnceWith(100);
  });

  it('starts only the latest requested run when asynchronous initialization completes', async () => {
    const wasm = pendingWasm<typeof create>();
    initialize.mockReturnValue(wasm.promise);
    controller.receive({ type: 'init', runId: 1, settings: DEFAULT_PRODUCER_SETTINGS });
    controller.receive({ type: 'init', runId: 2, settings: fast });
    controller.receive({ type: 'init', runId: 3, settings: { ...fast, instrumentCount: 2 } });
    expect(vi.getTimerCount()).toBe(0);
    wasm.resolve(create);
    await vi.advanceTimersByTimeAsync(0);

    expect(initialize).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledExactlyOnceWith(2);
    expect(events('ready').map((event) => event.runId)).toEqual([3]);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('reports init failures for the current run and only retries on an explicit request', async () => {
    initialize.mockRejectedValueOnce(new Error('Load failed'));
    controller.receive({ type: 'init', runId: 1, settings: DEFAULT_PRODUCER_SETTINGS });
    controller.receive({ type: 'init', runId: 2, settings: fast });
    await vi.advanceTimersByTimeAsync(0);
    expect(events('error')).toEqual([
      { type: 'error', runId: 2, message: 'Could not load market producer Wasm.' },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(create).not.toHaveBeenCalled();
    await start(3, fast);
    expect(initialize).toHaveBeenCalledTimes(2);
    expect(events('ready')).toHaveLength(1);
  });

  it('does not acknowledge a producer construction failure', async () => {
    create.mockImplementationOnce(() => {
      throw new Error('Construction failed');
    });
    await start();
    expect(events('ready')).toHaveLength(0);
    expect(events('error')[0].message).toContain('Could not construct');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases the run and cancels all timers on generation failure', async () => {
    const producer = await start(1, fast);
    producer.generateAndAccumulate
      .mockImplementationOnce(() => undefined)
      .mockImplementation(() => {
        throw "Cumulative volume exceeds JavaScript's safe integer limit.";
      });
    vi.advanceTimersByTime(500);
    expect(producer.generateAndAccumulate).toHaveBeenCalledTimes(2);
    expect(producer.free).toHaveBeenCalledOnce();
    expect(events('error')).toHaveLength(1);
    expect(events('error')[0].message).toContain('safe integer limit');
    expect(events('snapshot')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases the run if metric serialization fails and accepts a fresh run', async () => {
    const producer = await start(1, fast);
    producer.getMetrics.mockImplementationOnce(() => {
      throw new Error('Serialization failed');
    });
    vi.advanceTimersByTime(250);
    expect(events('error')[0].message).toBe('Could not publish instrument metrics.');
    expect(producer.free).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await start(2, fast);
    expect(initialize).toHaveBeenCalledOnce();
  });

  it('cancels generation and publication and releases the producer on disposal', async () => {
    const producer = await start(1, fast);
    vi.advanceTimersByTime(50);
    controller.receive({ type: 'dispose' });
    controller.receive({ type: 'resume', runId: 1 });
    controller.receive({ type: 'init', runId: 2, settings: fast });
    vi.advanceTimersByTime(1000);
    expect(producer.free).toHaveBeenCalledOnce();
    expect(producer.generateAndAccumulate).toHaveBeenCalledOnce();
    expect(events('snapshot')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not construct a producer after disposal during Wasm initialization', async () => {
    const wasm = pendingWasm<typeof create>();
    initialize.mockReturnValue(wasm.promise);
    controller.receive({ type: 'init', runId: 1, settings: fast });
    controller.dispose();
    wasm.resolve(create);
    await vi.advanceTimersByTimeAsync(0);
    expect(create).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
