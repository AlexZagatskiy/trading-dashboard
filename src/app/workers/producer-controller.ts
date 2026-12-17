import type { InstrumentMetrics, ProducerSettings } from '../core/models/market-data';
import {
  isInstrumentSnapshot,
  isMessageRecord,
  isProducerCommand,
  messageRunId,
  type ProducerEvent,
} from '../core/protocols/market-worker-protocol';

const SNAPSHOT_INTERVAL_MS = 250;

interface Producer {
  generateAndAccumulate(size: number): void;
  getMetrics(): unknown;
  free(): void;
}

type ProducerFactory = (instrumentCount: number) => Producer;
interface Timer {
  id: ReturnType<typeof setTimeout>;
}
type TimerSlot = 'generationTimer' | 'snapshotTimer';

interface Run {
  id: number;
  settings: Readonly<ProducerSettings>;
  producer?: Producer;
  running: boolean;
  dirty: boolean;
  lastSnapshotAt: number;
  generationTimer?: Timer;
  snapshotTimer?: Timer;
}

export class ProducerController {
  private latestRunId = 0;
  private activeRun?: Run;
  private wasmReady?: Promise<ProducerFactory>;
  private disposed = false;

  constructor(
    private readonly initialize: () => Promise<ProducerFactory>,
    private readonly post: (event: ProducerEvent) => void,
  ) {}

  receive(message: unknown): void {
    if (this.disposed) return;
    if (!isProducerCommand(message)) {
      const runId = messageRunId(message);
      if (
        runId !== undefined &&
        runId > this.latestRunId &&
        isMessageRecord(message) &&
        message['type'] === 'init'
      ) {
        this.post({ type: 'error', runId, message: 'Invalid producer settings.' });
      }
      return;
    }

    switch (message.type) {
      case 'init':
        if (message.runId > this.latestRunId) void this.start(message.runId, message.settings);
        break;
      case 'pause':
        if (this.activeRun?.id === message.runId) this.pause(this.activeRun);
        break;
      case 'resume':
        if (this.activeRun?.id === message.runId) this.resume(this.activeRun);
        break;
      case 'dispose':
        this.dispose();
        break;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.releaseRun();
  }

  private async start(id: number, settings: Readonly<ProducerSettings>): Promise<void> {
    this.latestRunId = id;
    this.releaseRun();
    const run: Run = {
      id,
      settings: { ...settings },
      running: false,
      dirty: false,
      lastSnapshotAt: 0,
    };
    this.activeRun = run;

    let context = 'Could not load market producer Wasm';
    try {
      this.wasmReady ??= Promise.resolve()
        .then(this.initialize)
        .catch((error: unknown) => {
          this.wasmReady = undefined;
          throw error;
        });
      const createProducer = await this.wasmReady;
      if (this.activeRun !== run) return;

      context = 'Could not construct the market producer';
      const producer = createProducer(run.settings.instrumentCount);
      run.producer = producer;
      context = 'Could not publish initial instrument metrics';
      const metrics = this.readMetrics(run, producer);

      run.running = true;
      this.scheduleGeneration(run, producer);
      this.post({ type: 'ready', runId: run.id, metrics });
      run.lastSnapshotAt = performance.now();
    } catch (error) {
      this.fail(run, context, error);
    }
  }

  private pause(run: Run): void {
    if (!run.running || !run.producer) return;
    run.running = false;
    this.cancel(run, 'generationTimer');
    this.cancel(run, 'snapshotTimer');
    try {
      if (run.dirty) this.publishSnapshot(run, run.producer);
      this.post({ type: 'status', runId: run.id, status: 'paused' });
    } catch (error) {
      this.fail(run, 'Could not publish paused instrument metrics', error);
    }
  }

  private resume(run: Run): void {
    if (run.running || !run.producer) return;
    try {
      run.running = true;
      this.scheduleGeneration(run, run.producer);
      this.post({ type: 'status', runId: run.id, status: 'running' });
    } catch (error) {
      this.fail(run, 'Could not resume the market producer', error);
    }
  }

  private scheduleGeneration(run: Run, producer: Producer): void {
    this.schedule(run, 'generationTimer', run.settings.batchInterval, () => {
      try {
        producer.generateAndAccumulate(run.settings.updatesPerBatch);
      } catch (error) {
        this.fail(run, 'Could not generate a market batch', error);
        return;
      }

      run.dirty = true;
      this.flushWhenDue(run, producer);
      if (this.activeRun === run) this.scheduleGeneration(run, producer);
    });
  }

  private flushWhenDue(run: Run, producer: Producer): void {
    if (!run.dirty || run.snapshotTimer) return;

    const delay = Math.ceil(SNAPSHOT_INTERVAL_MS - (performance.now() - run.lastSnapshotAt));
    if (delay > 0) {
      this.schedule(run, 'snapshotTimer', delay, () => this.flushWhenDue(run, producer));
      return;
    }

    try {
      this.publishSnapshot(run, producer);
    } catch (error) {
      this.fail(run, 'Could not publish instrument metrics', error);
    }
  }

  private publishSnapshot(run: Run, producer: Producer): void {
    this.post({ type: 'snapshot', runId: run.id, metrics: this.readMetrics(run, producer) });
    run.lastSnapshotAt = performance.now();
    run.dirty = false;
  }

  private readMetrics(run: Run, producer: Producer): InstrumentMetrics[] {
    const metrics = producer.getMetrics();
    if (!isInstrumentSnapshot(metrics) || metrics.length !== run.settings.instrumentCount) {
      throw new Error('Wasm returned an invalid instrument snapshot.');
    }
    return metrics;
  }

  private schedule(run: Run, slot: TimerSlot, delay: number, callback: () => void): void {
    const timer: Timer = {
      id: setTimeout(() => {
        if (this.activeRun !== run || !run.running || run[slot] !== timer) return;
        run[slot] = undefined;
        callback();
      }, delay),
    };
    run[slot] = timer;
  }

  private cancel(run: Run, slot: TimerSlot): void {
    clearTimeout(run[slot]?.id);
    run[slot] = undefined;
  }

  private releaseRun(): void {
    const run = this.activeRun;
    this.activeRun = undefined;
    if (!run) return;

    this.cancel(run, 'generationTimer');
    this.cancel(run, 'snapshotTimer');
    try {
      run.producer?.free();
    } catch (error) {
      console.error('Could not release the market producer', error);
    }
  }

  private fail(run: Run, context: string, error: unknown): void {
    if (this.activeRun !== run) return;

    this.releaseRun();
    console.error(context, error);
    // Rust validation and overflow errors cross the boundary as plain strings.
    const message = typeof error === 'string' ? `${context}: ${error}` : `${context}.`;
    this.post({ type: 'error', runId: run.id, message });
  }
}
