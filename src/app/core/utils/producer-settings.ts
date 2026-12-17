import type { ProducerSettings } from '../models/market-data';

export type ProducerSetting = keyof ProducerSettings;

export const PRODUCER_SETTING_LIMITS = {
  instrumentCount: { min: 1, max: 50 },
  updatesPerBatch: { min: 1, max: 1000 },
  batchInterval: { min: 50, max: 2000 },
} as const satisfies Record<ProducerSetting, { min: number; max: number }>;

const settingNames = Object.keys(PRODUCER_SETTING_LIMITS) as ProducerSetting[];

export function producerSettingError(setting: ProducerSetting, value: unknown) {
  if (value === null || value === undefined) {
    return 'required';
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'finite';
  }
  if (!Number.isInteger(value)) {
    return 'integer';
  }
  const { min, max } = PRODUCER_SETTING_LIMITS[setting];
  return value < min || value > max ? 'range' : null;
}

export function isValidProducerSetting(setting: ProducerSetting, value: unknown): value is number {
  return producerSettingError(setting, value) === null;
}

export function isValidProducerSettings(values: unknown): values is Readonly<ProducerSettings> {
  return (
    typeof values === 'object' &&
    values !== null &&
    settingNames.every(
      (name) =>
        name in values && isValidProducerSetting(name, (values as Record<string, unknown>)[name]),
    )
  );
}

export function sameProducerSettings(
  draft: Readonly<Record<ProducerSetting, number | null>>,
  settings: Readonly<ProducerSettings>,
): boolean {
  return settingNames.every((name) => draft[name] === settings[name]);
}

export function configuredUpdateRate(updatesPerBatch: number, batchInterval: number): number {
  return (updatesPerBatch * 1000) / batchInterval;
}
