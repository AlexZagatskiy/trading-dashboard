import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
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

const empty: InstrumentMetrics = {
  instrument: 'ALTO',
  lastPriceCents: null,
  spreadCents: null,
  volume: 0,
  vwapCents: null,
  imbalance: null,
};

const traded: InstrumentMetrics = {
  instrument: 'ALTO',
  lastPriceCents: 12543,
  spreadCents: 0,
  volume: 48310,
  vwapCents: 12510.875,
  imbalance: 0.374,
};

describe('Dashboard', () => {
  let fixture: ComponentFixture<AppShell>;
  let root: HTMLElement;
  let router: Router;
  const status = signal<ProducerStatus>('initializing');
  const metrics = signal<readonly InstrumentMetrics[]>([empty]);
  const appliedSettings = signal<Readonly<ProducerSettings>>(DEFAULT_PRODUCER_SETTINGS);
  const errorMessage = signal<string | null>(null);
  const producerRunId = signal(1);
  const pause = vi.fn(() => status.set('paused'));
  const resume = vi.fn(() => status.set('running'));

  function action(): HTMLButtonElement {
    return root.querySelector<HTMLButtonElement>('.producer-action')!;
  }

  function disclosure(instrument: string): HTMLButtonElement {
    return Array.from(root.querySelectorAll<HTMLButtonElement>('.disclosure')).find((button) =>
      button.getAttribute('aria-label')?.includes(instrument),
    )!;
  }

  beforeEach(async () => {
    status.set('initializing');
    metrics.set([empty]);
    appliedSettings.set(DEFAULT_PRODUCER_SETTINGS);
    errorMessage.set(null);
    producerRunId.set(1);
    pause.mockClear();
    resume.mockClear();
    TestBed.configureTestingModule({
      imports: [AppShell],
      providers: [
        provideRouter(routes),
        {
          provide: MarketDataService,
          useValue: {
            status,
            isChangingStatus: signal(false),
            metrics,
            appliedSettings,
            isApplyingSettings: signal(false),
            errorMessage,
            producerRunId,
            pause,
            resume,
          },
        },
      ],
    });
    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(AppShell);
    root = fixture.nativeElement;
    await router.navigateByUrl('/dashboard');
    fixture.detectChanges();
  });

  it('renders the six metrics with formatted values and distinguishes zero from unavailable', () => {
    metrics.set([traded, { ...empty, instrument: 'BRIO' }]);
    fixture.detectChanges();

    const rows = root.querySelectorAll<HTMLTableRowElement>('tbody tr');
    expect(rows[0].cells[0].textContent?.trim()).toBe('ALTO');
    expect(
      Array.from(rows[0].cells)
        .slice(1, 5)
        .map((cell) => cell.textContent?.trim()),
    ).toEqual(['$125.43', '$0.00', '48,310', '$125.11']);
    expect(rows[0].querySelector('.indicator')?.textContent).toContain('+0.37');
    expect(
      Array.from(rows[1].cells)
        .slice(1, 5)
        .map((cell) => cell.textContent?.trim()),
    ).toEqual(['—', '—', '0', '—']);
    expect(rows[1].querySelector('.indicator')?.textContent?.trim()).toBe('—');
  });

  it('keeps the full instrument name available when the row label is truncated', () => {
    const instrument = 'ALTO International Markets Preferred Shares';
    metrics.set([{ ...traded, instrument }]);
    fixture.detectChanges();

    const nameCell = root.querySelector('tbody th[scope="row"]')!;
    expect(nameCell.classList.contains('truncate')).toBe(true);
    expect(nameCell.textContent?.trim()).toBe(instrument);
    expect(nameCell.getAttribute('title')).toBe(instrument);
  });

  it.each([
    [0.37, 'positive', '+0.37', '↗'],
    [-0.24, 'negative', '−0.24', '↘'],
    [0, 'zero', '0.00', ''],
    [-0.004, 'zero', '0.00', ''],
    [null, 'unavailable', '—', ''],
  ])(
    'renders imbalance %s with the corresponding direction and accessible text',
    (value, direction, displayed, arrow) => {
      metrics.set([{ ...traded, imbalance: value }]);
      fixture.detectChanges();

      const indicator = root.querySelector('.indicator')!;
      expect(indicator.getAttribute('data-direction')).toBe(direction);
      expect(indicator.textContent).toContain(displayed);
      const arrowSlot = indicator.querySelector('.arrow');
      expect(arrowSlot).not.toBeNull();
      expect(arrowSlot!.textContent.trim()).toBe(arrow);
      expect(indicator.nextElementSibling?.textContent).toContain(`Imbalance ${direction}`);
    },
  );

  it('reflects producer status, calls Pause and Resume, and keeps metrics visible in Error', () => {
    const statusRegion = root.querySelector('[role="status"]')!;
    expect(statusRegion.textContent).toContain('Initializing');
    expect(action().disabled).toBe(true);
    expect(root.querySelector('a[href="/settings"]')).toBeTruthy();

    status.set('running');
    metrics.set([traded]);
    fixture.detectChanges();
    expect(statusRegion.textContent).toContain('Running');
    expect(action().disabled).toBe(false);
    action().click();
    fixture.detectChanges();
    expect(pause).toHaveBeenCalledOnce();
    expect(statusRegion.textContent).toContain('Paused');
    expect(action().textContent).toContain('Resume');
    expect(root.querySelector('.last-price')?.textContent).toBe('$125.43');
    expect(root.querySelector('footer')?.textContent).toContain('≈ 200');
    action().click();
    fixture.detectChanges();
    expect(resume).toHaveBeenCalledOnce();
    expect(action().textContent).toContain('Pause');

    errorMessage.set('Feed disconnected.');
    status.set('error');
    fixture.detectChanges();
    expect(statusRegion.textContent).toContain('Error');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Feed disconnected.');
    expect(action().disabled).toBe(true);
    expect(root.querySelector('a[href="/settings"]')).toBeTruthy();
    expect(root.querySelector('.last-price')?.textContent).toBe('$125.43');
  });

  it('navigates through Settings and preserves the shared service state', async () => {
    status.set('paused');
    metrics.set([traded]);
    fixture.detectChanges();
    root.querySelector<HTMLAnchorElement>('a[href="/settings"]')!.click();
    await fixture.whenStable();
    expect(router.url).toBe('/settings');
    expect(root.querySelector('h1')?.textContent).toBe('Settings');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Paused');
    root.querySelector<HTMLAnchorElement>('a[href="/dashboard"]')!.click();
    await fixture.whenStable();
    expect(router.url).toBe('/dashboard');
    expect(action().textContent).toContain('Resume');
    expect(root.querySelector('.last-price')?.textContent).toBe('$125.43');
  });

  it('expands independently, updates details in place, and forgets removed instruments', () => {
    const brio = { ...traded, instrument: 'BRIO' };
    metrics.set([traded, brio]);
    fixture.detectChanges();
    const altoButton = disclosure('ALTO');
    const altoRow = altoButton.closest('tr');
    expect(altoButton.getAttribute('aria-expanded')).toBe('false');

    altoButton.click();
    disclosure('BRIO').click();
    fixture.detectChanges();
    expect(altoButton.getAttribute('aria-expanded')).toBe('true');
    const details = root.querySelector(`#${altoButton.getAttribute('aria-controls')}`)!;
    expect(details.previousElementSibling).toBe(altoRow);
    expect(details.querySelector('td')?.colSpan).toBe(4);
    expect(root.querySelectorAll('.detail-row')).toHaveLength(2);

    metrics.set([{ ...traded, volume: 291000 }, brio]);
    fixture.detectChanges();
    expect(disclosure('ALTO')).toBe(altoButton);
    expect(details.textContent).toContain('291,000');
    altoButton.click();
    fixture.detectChanges();
    expect(altoButton.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelectorAll('.detail-row')).toHaveLength(1);

    metrics.set([traded]);
    fixture.detectChanges();
    metrics.set([traded, brio]);
    fixture.detectChanges();
    expect(disclosure('BRIO').getAttribute('aria-expanded')).toBe('false');

    altoButton.click();
    fixture.detectChanges();
    producerRunId.set(2);
    fixture.detectChanges();
    expect(altoButton.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders 50 instruments and the rate from the applied configuration', () => {
    metrics.set(
      Array.from({ length: 50 }, (_, index) => ({ ...empty, instrument: `TEST${index + 1}` })),
    );
    appliedSettings.set({ instrumentCount: 50, updatesPerBatch: 125, batchInterval: 400 });
    fixture.detectChanges();
    expect(root.querySelectorAll('tbody .instrument-row')).toHaveLength(50);
    const footer = root.querySelector('footer')!;
    expect(footer.textContent).toContain('50 instruments');
    expect(footer.textContent).toContain('125 updates / batch');
    expect(footer.textContent).toContain('400 ms interval');
    expect(footer.textContent).toContain('≈ 312.5');
    expect(footer.querySelector('.rate')?.getAttribute('title')).toBe(
      'Approximate configured throughput',
    );
  });
});
