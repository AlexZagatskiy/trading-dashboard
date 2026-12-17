import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroupDirective } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { AppShell } from '../../app-shell/app-shell';
import { routes } from '../../app.routes';
import {
  DEFAULT_PRODUCER_SETTINGS,
  InstrumentMetrics,
  ProducerSettings,
  ProducerStatus,
} from '../../core/models/market-data';
import { MarketDataService } from '../../core/services/market-data.service';
import { PRODUCER_SETTING_LIMITS } from '../../core/utils/producer-settings';

describe('Settings', () => {
  let fixture: ComponentFixture<AppShell>;
  let router: Router;
  let root: HTMLElement;
  const appliedSettings = signal<Readonly<ProducerSettings>>(DEFAULT_PRODUCER_SETTINGS);
  const isApplyingSettings = signal(false);
  const status = signal<ProducerStatus>('running');
  const metrics = signal<readonly InstrumentMetrics[]>([]);
  const applySettings = vi.fn<(settings: Readonly<ProducerSettings>) => Promise<void>>();

  const numberInput = (key: keyof ProducerSettings) =>
    root.querySelector<HTMLInputElement>(`input[type="number"]#${key}`)!;
  const slider = (key: keyof ProducerSettings) =>
    root.querySelector<HTMLInputElement>(`input[type="range"]#${key}-slider`)!;
  const applyButton = () =>
    root.querySelector<HTMLButtonElement>('button[aria-describedby="apply-consequence"]')!;
  const resetButton = () => root.querySelector<HTMLButtonElement>('button.btn-secondary')!;
  const formStatus = () => root.querySelector('form [role="status"]')!.textContent!.trim();
  const rate = () =>
    root.querySelector('section[aria-labelledby="rate-heading"] > p')!.textContent!;

  function enter(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function clickApply(): void {
    applyButton().click();
    fixture.detectChanges();
  }

  function advancePreview(ms = 150): void {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    applySettings.mockReset().mockImplementation(async (settings) => {
      appliedSettings.set(settings);
    });
    appliedSettings.set(DEFAULT_PRODUCER_SETTINGS);
    isApplyingSettings.set(false);
    status.set('running');
    metrics.set([]);
    TestBed.configureTestingModule({
      imports: [AppShell],
      providers: [
        provideRouter(routes),
        {
          provide: MarketDataService,
          useValue: {
            appliedSettings,
            isApplyingSettings,
            isChangingStatus: signal(false),
            status,
            metrics,
            errorMessage: signal(null),
            producerRunId: signal(1),
            applySettings,
          },
        },
      ],
    });
    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(AppShell);
    root = fixture.nativeElement;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function openSettings(): Promise<void> {
    await router.navigateByUrl('/settings');
    fixture.detectChanges();
  }

  it('initializes controls from the defaults and blocks submission of an unchanged draft', async () => {
    await openSettings();
    for (const [key, value] of Object.entries(DEFAULT_PRODUCER_SETTINGS)) {
      expect(numberInput(key as keyof ProducerSettings).valueAsNumber).toBe(value);
      expect(slider(key as keyof ProducerSettings).valueAsNumber).toBe(value);
    }
    expect(root.querySelectorAll('input[type="number"]')).toHaveLength(3);
    expect(root.querySelectorAll('input[type="range"]')).toHaveLength(3);
    expect(formStatus()).toBe('No changes');
    expect(applyButton().disabled).toBe(true);
    expect(resetButton().disabled).toBe(true);
    expect(rate()).toContain('≈ 200 updates/s');
    clickApply();
    expect(applySettings).not.toHaveBeenCalled();
  });

  it('lets an unchanged configuration be retried after a producer error', async () => {
    status.set('error');
    await openSettings();

    expect(formStatus()).toBe('No changes');
    expect(applyButton().disabled).toBe(false);
    clickApply();
    expect(applySettings).toHaveBeenCalledExactlyOnceWith(DEFAULT_PRODUCER_SETTINGS);
  });

  it('blocks submission while Angular reports the form as invalid', async () => {
    await openSettings();
    enter(numberInput('instrumentCount'), '6');
    const form = fixture.debugElement
      .query(By.directive(FormGroupDirective))
      .injector.get(FormGroupDirective).form;
    form.setErrors({ invalidDraft: true });
    fixture.detectChanges();

    expect(applyButton().disabled).toBe(true);
    clickApply();
    expect(applySettings).not.toHaveBeenCalled();

    form.setErrors(null);
    fixture.detectChanges();
    expect(applyButton().disabled).toBe(false);
  });

  it.each(['instrumentCount', 'updatesPerBatch', 'batchInterval'] as const)(
    'accepts both %s boundaries and rejects out-of-range values and fractions',
    async (key) => {
      const { min, max } = PRODUCER_SETTING_LIMITS[key];
      await openSettings();
      expect(slider(key).min).toBe(String(min));
      expect(slider(key).max).toBe(String(max));
      for (const value of [min, max]) {
        enter(numberInput(key), String(value));
        expect(applyButton().disabled).toBe(false);
        expect(slider(key).valueAsNumber).toBe(value);
      }
      for (const value of [min - 1, max + 1, min + 0.5]) {
        enter(numberInput(key), String(value));
        expect(applyButton().disabled).toBe(true);
        expect(numberInput(key).valueAsNumber).toBe(value);
        expect(numberInput(key).getAttribute('aria-invalid')).toBe('true');
        expect(slider(key).valueAsNumber).toBe(max);
      }
    },
  );

  it('validates an empty number input immediately and lets the slider restore a value', async () => {
    await openSettings();
    const input = numberInput('updatesPerBatch');
    enter(input, '225');
    input.focus();
    enter(input, '');

    expect(root.ownerDocument.activeElement).toBe(input);
    expect(formStatus()).toBe('Invalid settings');
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain('updatesPerBatch-error');
    expect(root.querySelector('#updatesPerBatch-error')?.textContent).toContain('Enter a value.');
    expect(slider('updatesPerBatch').valueAsNumber).toBe(225);
    expect(rate()).toContain('—');
    clickApply();
    expect(applySettings).not.toHaveBeenCalled();

    const form = fixture.debugElement
      .query(By.directive(FormGroupDirective))
      .injector.get(FormGroupDirective).form;
    form.get('updatesPerBatch')!.setValue(Infinity);
    fixture.detectChanges();
    expect(applyButton().disabled).toBe(true);
    expect(root.querySelector('#updatesPerBatch-error')?.textContent).toContain(
      'Enter a finite number.',
    );
    expect(rate()).not.toMatch(/NaN|Infinity/);

    enter(slider('updatesPerBatch'), '275');
    expect(numberInput('updatesPerBatch').valueAsNumber).toBe(275);
    expect(root.querySelector('#updatesPerBatch-error')).toBeNull();
    expect(formStatus()).toBe('Unsaved changes');
    advancePreview();
    expect(rate()).toContain('≈ 550 updates/s');
  });

  it('applies a number field edit only through the Apply Changes button', async () => {
    await openSettings();
    const input = numberInput('updatesPerBatch');
    input.focus();
    enter(input, '237');
    expect(slider('updatesPerBatch').valueAsNumber).toBe(237);
    expect(applyButton().disabled).toBe(false);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    input.form!.requestSubmit();
    expect(applySettings).not.toHaveBeenCalled();

    clickApply();
    expect(applySettings).toHaveBeenCalledExactlyOnceWith({
      ...DEFAULT_PRODUCER_SETTINGS,
      updatesPerBatch: 237,
    });
  });

  it('compares exact draft values and updates throughput independently of instrument count', async () => {
    await openSettings();
    enter(slider('instrumentCount'), '50');
    expect(formStatus()).toBe('Unsaved changes');
    expect(rate()).toContain('≈ 200 updates/s');
    enter(numberInput('instrumentCount'), '5');
    expect(formStatus()).toBe('No changes');
    expect(applyButton().disabled).toBe(true);
    enter(slider('updatesPerBatch'), '1');
    expect(applyButton().disabled).toBe(false);
    advancePreview();
    expect(rate()).toContain('≈ 2 updates/s');
    enter(numberInput('batchInterval'), '75');
    advancePreview();
    expect(rate()).toContain('≈ 13.33 updates/s');
    enter(numberInput('batchInterval'), '0');
    expect(rate()).toContain('—');
    expect(applySettings).not.toHaveBeenCalled();
  });

  it.each([
    ['updatesPerBatch', 237, 225, 250],
    ['batchInterval', 568, 550, 600],
  ] as const)(
    'uses coarser slider steps for %s and keeps typed integers exact',
    async (key, typed, lower, higher) => {
      await openSettings();
      enter(numberInput(key), String(typed));
      expect(slider(key).valueAsNumber).toBe(typed);

      slider(key).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }),
      );
      fixture.detectChanges();
      expect(numberInput(key).valueAsNumber).toBe(higher);
      expect(slider(key).valueAsNumber).toBe(higher);

      enter(slider(key), String(typed));
      expect(numberInput(key).valueAsNumber).toBe(lower);
      expect(slider(key).valueAsNumber).toBe(lower);

      enter(slider(key), slider(key).min);
      expect(numberInput(key).value).toBe(slider(key).min);
      enter(slider(key), slider(key).max);
      expect(numberInput(key).value).toBe(slider(key).max);
    },
  );

  it('updates the rate after 150 ms of quiet and clears invalid rates immediately', async () => {
    await openSettings();
    enter(slider('updatesPerBatch'), '250');
    advancePreview(100);
    expect(rate()).toContain('≈ 200 updates/s');
    enter(slider('batchInterval'), '1000');
    advancePreview(100);
    expect(rate()).toContain('≈ 200 updates/s');
    enter(slider('instrumentCount'), '25');
    advancePreview(49);
    expect(rate()).toContain('≈ 200 updates/s');
    advancePreview(1);
    expect(rate()).toContain('≈ 250 updates/s');

    enter(numberInput('batchInterval'), '1250');
    enter(numberInput('batchInterval'), '');
    expect(rate()).toContain('—');
    advancePreview();
    expect(rate()).toContain('—');
  });

  it('restores valid draft defaults without applying or changing the paused producer', async () => {
    appliedSettings.set({ instrumentCount: 8, updatesPerBatch: 240, batchInterval: 750 });
    status.set('paused');
    await openSettings();
    expect(formStatus()).toBe('No changes');
    expect(applyButton().disabled).toBe(true);
    expect(numberInput('instrumentCount').valueAsNumber).toBe(8);
    expect(slider('updatesPerBatch').valueAsNumber).toBe(240);
    expect(numberInput('batchInterval').valueAsNumber).toBe(750);
    expect(rate()).toContain('≈ 320 updates/s');

    enter(numberInput('batchInterval'), '');
    resetButton().click();
    fixture.detectChanges();
    for (const [key, value] of Object.entries(DEFAULT_PRODUCER_SETTINGS)) {
      expect(numberInput(key as keyof ProducerSettings).valueAsNumber).toBe(value);
      expect(slider(key as keyof ProducerSettings).valueAsNumber).toBe(value);
    }
    expect(formStatus()).toBe('Unsaved changes');
    expect(resetButton().disabled).toBe(true);
    expect(applyButton().disabled).toBe(false);
    expect(root.querySelector('#batchInterval-error')).toBeNull();
    expect(applySettings).not.toHaveBeenCalled();
    expect(status()).toBe('paused');
    advancePreview();
    expect(rate()).toContain('≈ 200 updates/s');
  });

  it('applies the complete draft while paused and blocks duplicate submissions until accepted', async () => {
    status.set('paused');
    let accept!: () => void;
    applySettings.mockImplementation(
      (settings) =>
        new Promise((resolve) => {
          isApplyingSettings.set(true);
          accept = () => {
            appliedSettings.set(settings);
            status.set('running');
            isApplyingSettings.set(false);
            resolve();
          };
        }),
    );
    await openSettings();
    enter(numberInput('instrumentCount'), '50');
    enter(slider('updatesPerBatch'), '1');
    enter(numberInput('batchInterval'), '2000');
    expect(applySettings).not.toHaveBeenCalled();

    clickApply();
    clickApply();
    expect(formStatus()).toBe('Applying…');
    expect(applyButton().disabled).toBe(true);
    expect(applySettings).toHaveBeenCalledExactlyOnceWith({
      instrumentCount: 50,
      updatesPerBatch: 1,
      batchInterval: 2000,
    });
    accept();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(formStatus()).toBe('No changes');
    expect(applyButton().disabled).toBe(true);
    expect(router.url).toBe('/settings');
  });

  it('preserves the draft, reports a failed apply, and allows retry', async () => {
    applySettings.mockRejectedValueOnce(new Error('Producer initialization failed.'));
    await openSettings();
    enter(numberInput('instrumentCount'), '11');
    clickApply();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('form [role="alert"]')?.textContent).toContain(
      'Producer initialization failed.',
    );
    expect(numberInput('instrumentCount').valueAsNumber).toBe(11);
    expect(appliedSettings().instrumentCount).toBe(5);
    expect(formStatus()).toBe('Unsaved changes');
    expect(applyButton().disabled).toBe(false);
    clickApply();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(formStatus()).toBe('No changes');
  });

  it('keeps unsaved edits when leaving is canceled and discards them when confirmed', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    status.set('paused');
    const snapshot: readonly InstrumentMetrics[] = [
      {
        instrument: 'ALTO',
        lastPriceCents: 5000,
        spreadCents: 2,
        volume: 5,
        vwapCents: 5000,
        imbalance: null,
      },
    ];
    metrics.set(snapshot);
    await openSettings();
    enter(numberInput('instrumentCount'), '12');

    root.querySelector<HTMLAnchorElement>('a[href="/dashboard"]')!.click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledWith(
      'Your settings changes have not been applied. Leave Settings?',
    );
    expect(router.url).toBe('/settings');
    expect(numberInput('instrumentCount').valueAsNumber).toBe(12);
    expect(formStatus()).toBe('Unsaved changes');

    root.querySelector<HTMLAnchorElement>('a[href="/dashboard"]')!.click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(router.url).toBe('/dashboard');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Paused');
    expect(metrics()).toBe(snapshot);
    expect(applySettings).not.toHaveBeenCalled();

    root.querySelector<HTMLAnchorElement>('a[href="/settings"]')!.click();
    await fixture.whenStable();
    expect(router.url).toBe('/settings');
    expect(numberInput('instrumentCount').valueAsNumber).toBe(5);
    expect(formStatus()).toBe('No changes');
  });

  it('leaves without confirmation when the draft matches the applied settings', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await openSettings();
    enter(numberInput('instrumentCount'), '12');
    enter(numberInput('instrumentCount'), '5');

    root.querySelector<HTMLAnchorElement>('a[href="/dashboard"]')!.click();
    await fixture.whenStable();

    expect(router.url).toBe('/dashboard');
    expect(confirm).not.toHaveBeenCalled();
  });
});
