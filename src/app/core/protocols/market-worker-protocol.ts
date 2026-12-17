import type { InstrumentMetrics, ProducerSettings, ProducerStatus } from '../models/market-data';
import { isValidProducerSettings, PRODUCER_SETTING_LIMITS } from '../utils/producer-settings';

export type ProducerCommand =
  | { type: 'init'; runId: number; settings: Readonly<ProducerSettings> }
  | { type: 'pause'; runId: number }
  | { type: 'resume'; runId: number }
  | { type: 'dispose' };

export type ProducerEvent =
  | { type: 'ready'; runId: number; metrics: InstrumentMetrics[] }
  | { type: 'snapshot'; runId: number; metrics: InstrumentMetrics[] }
  | { type: 'status'; runId: number; status: Extract<ProducerStatus, 'paused' | 'running'> }
  | { type: 'error'; runId: number; message: string };

export function isMessageRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isInteger(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

export function messageRunId(value: unknown): number | undefined {
  return isMessageRecord(value) && isInteger(value['runId'], 1) ? value['runId'] : undefined;
}

export function isProducerCommand(value: unknown): value is ProducerCommand {
  if (!isMessageRecord(value)) return false;
  if (value['type'] === 'dispose') return true;
  if (messageRunId(value) === undefined) return false;

  switch (value['type']) {
    case 'init':
      return isValidProducerSettings(value['settings']);
    case 'pause':
    case 'resume':
      return true;
    default:
      return false;
  }
}

export function isProducerEvent(value: unknown): value is ProducerEvent {
  if (!isMessageRecord(value) || messageRunId(value) === undefined) return false;

  switch (value['type']) {
    case 'ready':
    case 'snapshot':
      return isInstrumentSnapshot(value['metrics']);
    case 'status':
      return value['status'] === 'paused' || value['status'] === 'running';
    case 'error':
      return typeof value['message'] === 'string';
    default:
      return false;
  }
}

export function isInstrumentSnapshot(value: unknown): value is InstrumentMetrics[] {
  if (
    !Array.isArray(value) ||
    value.length < PRODUCER_SETTING_LIMITS.instrumentCount.min ||
    value.length > PRODUCER_SETTING_LIMITS.instrumentCount.max
  ) {
    return false;
  }

  const symbols = new Set<string>();
  for (const row of value as unknown[]) {
    if (!isInstrumentMetrics(row) || symbols.has(row.instrument)) return false;
    symbols.add(row.instrument);
  }
  return true;
}

function isInstrumentMetrics(value: unknown): value is InstrumentMetrics {
  if (!isMessageRecord(value)) return false;
  const { instrument, lastPriceCents, spreadCents, volume, vwapCents, imbalance } = value;
  return (
    typeof instrument === 'string' &&
    instrument.length > 0 &&
    (lastPriceCents === null || isInteger(lastPriceCents, 1)) &&
    (spreadCents === null || isInteger(spreadCents, 1)) &&
    isInteger(volume, 0) &&
    (vwapCents === null ||
      (typeof vwapCents === 'number' && Number.isFinite(vwapCents) && vwapCents > 0)) &&
    (imbalance === null || (typeof imbalance === 'number' && imbalance >= -1 && imbalance <= 1))
  );
}
