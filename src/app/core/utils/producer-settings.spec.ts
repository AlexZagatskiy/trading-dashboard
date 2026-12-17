import { DEFAULT_PRODUCER_SETTINGS } from '../models/market-data';
import {
  configuredUpdateRate,
  isValidProducerSetting,
  isValidProducerSettings,
  PRODUCER_SETTING_LIMITS,
  producerSettingError,
  sameProducerSettings,
} from './producer-settings';

describe('producer settings validation', () => {
  it('uses the required producer setting ranges', () => {
    expect(PRODUCER_SETTING_LIMITS).toEqual({
      instrumentCount: { min: 1, max: 50 },
      updatesPerBatch: { min: 1, max: 1000 },
      batchInterval: { min: 50, max: 2000 },
    });
  });

  it.each(['instrumentCount', 'updatesPerBatch', 'batchInterval'] as const)(
    'accepts both %s limits and rejects values outside them',
    (setting) => {
      const { min, max } = PRODUCER_SETTING_LIMITS[setting];
      expect(isValidProducerSetting(setting, min)).toBe(true);
      expect(isValidProducerSetting(setting, max)).toBe(true);
      expect(producerSettingError(setting, min - 1)).toBe('range');
      expect(producerSettingError(setting, max + 1)).toBe('range');
    },
  );

  it.each([
    [null, 'required'],
    [undefined, 'required'],
    ['100', 'finite'],
    [NaN, 'finite'],
    [Infinity, 'finite'],
    [100.5, 'integer'],
  ])('reports %s as a %s validation error', (value, error) => {
    expect(producerSettingError('updatesPerBatch', value)).toBe(error);
    expect(isValidProducerSetting('updatesPerBatch', value)).toBe(false);
  });

  it('accepts complete settings with fewer updates than instruments', () => {
    expect(isValidProducerSettings(DEFAULT_PRODUCER_SETTINGS)).toBe(true);
    expect(
      isValidProducerSettings({
        ...DEFAULT_PRODUCER_SETTINGS,
        updatesPerBatch: PRODUCER_SETTING_LIMITS.updatesPerBatch.min,
      }),
    ).toBe(true);
  });

  it('rejects invalid and incomplete settings objects', () => {
    for (const settings of [
      null,
      'settings',
      { instrumentCount: 5, batchInterval: 500 },
      { ...DEFAULT_PRODUCER_SETTINGS, batchInterval: null },
      {
        ...DEFAULT_PRODUCER_SETTINGS,
        instrumentCount: PRODUCER_SETTING_LIMITS.instrumentCount.max + 1,
      },
    ]) {
      expect(isValidProducerSettings(settings)).toBe(false);
    }
  });
});

describe('sameProducerSettings', () => {
  it('matches values across separate objects regardless of property order', () => {
    const draft = { batchInterval: 500, updatesPerBatch: 100, instrumentCount: 5 };
    expect(sameProducerSettings(draft, DEFAULT_PRODUCER_SETTINGS)).toBe(true);
  });

  it.each([{ instrumentCount: 6 }, { updatesPerBatch: 125 }, { batchInterval: null }])(
    'detects a changed or empty draft field %j',
    (change) => {
      const draft = { ...DEFAULT_PRODUCER_SETTINGS, ...change };
      expect(sameProducerSettings(draft, DEFAULT_PRODUCER_SETTINGS)).toBe(false);
    },
  );
});

describe('configuredUpdateRate', () => {
  it.each([
    [100, 500, 200],
    [
      PRODUCER_SETTING_LIMITS.updatesPerBatch.max,
      PRODUCER_SETTING_LIMITS.batchInterval.min,
      20_000,
    ],
    [1, 75, 40 / 3],
  ])('converts %i updates per %i ms to updates per second', (updates, interval, expected) => {
    expect(configuredUpdateRate(updates, interval)).toBe(expected);
  });
});
