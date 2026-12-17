import { DEFAULT_PRODUCER_SETTINGS, type InstrumentMetrics } from '../models/market-data';
import {
  isInstrumentSnapshot,
  isMessageRecord,
  isProducerCommand,
  isProducerEvent,
  messageRunId,
  type ProducerCommand,
  type ProducerEvent,
} from './market-worker-protocol';
import { PRODUCER_SETTING_LIMITS } from '../utils/producer-settings';

const empty: InstrumentMetrics = {
  instrument: 'ALTO',
  lastPriceCents: null,
  spreadCents: null,
  volume: 0,
  vwapCents: null,
  imbalance: null,
};

const traded: InstrumentMetrics = {
  instrument: 'BRIO',
  lastPriceCents: 10_001,
  spreadCents: 2,
  volume: 40,
  vwapCents: 10_000.5,
  imbalance: 0,
};

describe('market worker protocol', () => {
  it('recognizes message records and rejects primitive values', () => {
    expect(isMessageRecord({ runId: 1 })).toBe(true);
    for (const value of [null, undefined, true, 1, 'pause']) {
      expect(isMessageRecord(value)).toBe(false);
    }
  });

  it('reads only positive safe integer run IDs', () => {
    expect(messageRunId({ runId: 1 })).toBe(1);
    expect(messageRunId({ runId: Number.MAX_SAFE_INTEGER })).toBe(Number.MAX_SAFE_INTEGER);
    for (const runId of [undefined, '1', 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(messageRunId({ runId })).toBeUndefined();
    }
    expect(messageRunId(null)).toBeUndefined();
  });

  it('accepts each command and allows Dispose without a run ID', () => {
    const commands: ProducerCommand[] = [
      { type: 'init', runId: 1, settings: DEFAULT_PRODUCER_SETTINGS },
      { type: 'pause', runId: 1 },
      { type: 'resume', runId: 1 },
      { type: 'dispose' },
    ];
    for (const command of commands) expect(isProducerCommand(command)).toBe(true);
  });

  it('rejects malformed commands and incomplete or invalid initial settings', () => {
    const invalidCommands = [
      null,
      { type: 'start', runId: 1 },
      { type: 'pause' },
      { type: 'resume', runId: '1' },
      { type: 'init', runId: 1 },
      { type: 'init', runId: 1, settings: { instrumentCount: 5, batchInterval: 500 } },
      { type: 'init', runId: 1, settings: { ...DEFAULT_PRODUCER_SETTINGS, updatesPerBatch: 0 } },
    ];
    for (const command of invalidCommands) expect(isProducerCommand(command)).toBe(false);
  });

  it('accepts each event variant for a valid run', () => {
    const events: ProducerEvent[] = [
      { type: 'ready', runId: 1, metrics: [empty] },
      { type: 'snapshot', runId: 1, metrics: [empty, traded] },
      { type: 'status', runId: 1, status: 'running' },
      { type: 'status', runId: 1, status: 'paused' },
      { type: 'error', runId: 1, message: 'Producer failed' },
    ];
    for (const event of events) expect(isProducerEvent(event)).toBe(true);
  });

  it('rejects events with invalid run IDs, discriminants, or payloads', () => {
    const invalidEvents = [
      'ready',
      { type: 'error', message: 'Missing run ID' },
      { type: 'status', runId: 1.5, status: 'running' },
      { type: 'dispose', runId: 1 },
      { type: 'ready', runId: 1 },
      { type: 'snapshot', runId: 1, metrics: [{ ...traded, volume: -1 }] },
      { type: 'status', runId: 1, status: 'initializing' },
      { type: 'error', runId: 1, message: { detail: 'Producer failed' } },
    ];
    for (const event of invalidEvents) expect(isProducerEvent(event)).toBe(false);
  });
});

describe('isInstrumentSnapshot', () => {
  it('accepts empty instrument metrics, fractional VWAP, and the imbalance endpoints', () => {
    expect(
      isInstrumentSnapshot([
        empty,
        traded,
        { ...traded, instrument: 'CAVO', imbalance: -1 },
        { ...traded, instrument: 'DUNE', imbalance: 1, volume: Number.MAX_SAFE_INTEGER },
      ]),
    ).toBe(true);
  });

  it('rejects a missing, empty, oversized, or duplicate instrument set', () => {
    const maximum = Array.from({ length: PRODUCER_SETTING_LIMITS.instrumentCount.max }, (_, i) => ({
      ...empty,
      instrument: `TEST${i + 1}`,
    }));
    expect(isInstrumentSnapshot(maximum)).toBe(true);
    expect(isInstrumentSnapshot([...maximum, empty])).toBe(false);
    expect(isInstrumentSnapshot([traded, { ...traded, volume: 41 }])).toBe(false);
    expect(isInstrumentSnapshot([])).toBe(false);
    expect(isInstrumentSnapshot(empty)).toBe(false);
  });

  it.each([
    ['empty symbol', { ...empty, instrument: '' }],
    ['missing price', { ...empty, lastPriceCents: undefined }],
    ['zero price', { ...traded, lastPriceCents: 0 }],
    ['fractional spread', { ...traded, spreadCents: 1.5 }],
    ['fractional volume', { ...traded, volume: 1.5 }],
    ['null volume', { ...empty, volume: null }],
    ['unsafe volume', { ...traded, volume: Number.MAX_SAFE_INTEGER + 1 }],
    ['infinite VWAP', { ...traded, vwapCents: Infinity }],
    ['zero VWAP', { ...traded, vwapCents: 0 }],
    ['imbalance above one', { ...traded, imbalance: 1.01 }],
    ['imbalance below minus one', { ...traded, imbalance: -1.01 }],
    ['non-numeric imbalance', { ...traded, imbalance: '0' }],
    ['non-object row', null],
  ])('rejects a snapshot containing a row with %s', (_description, row) => {
    expect(isInstrumentSnapshot([row])).toBe(false);
  });
});
