import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { debounce, distinctUntilChanged, filter, map, of, timer } from 'rxjs';
import { DEFAULT_PRODUCER_SETTINGS } from '../../core/models/market-data';
import {
  configuredUpdateRate,
  isValidProducerSettings,
  PRODUCER_SETTING_LIMITS,
  ProducerSetting,
  producerSettingError,
  sameProducerSettings,
} from '../../core/models/producer-settings';
import { MarketDataService } from '../../core/services/market-data.service';

const FIELD_INFO = [
  {
    key: 'instrumentCount',
    label: 'Instruments',
    description: 'Number of instruments to simulate.',
    unit: '',
    sliderStep: 1,
  },
  {
    key: 'updatesPerBatch',
    label: 'Updates per batch',
    description: 'Number of updates generated in each batch.',
    unit: '',
    sliderStep: 25,
  },
  {
    key: 'batchInterval',
    label: 'Batch interval',
    description: 'Time between batches in milliseconds.',
    unit: 'ms',
    sliderStep: 50,
  },
] as const;

const RATE_PREVIEW_DELAY_MS = 150;

function draftUpdateRate({
  updatesPerBatch,
  batchInterval,
}: Record<ProducerSetting, number | null>) {
  if (
    updatesPerBatch === null ||
    batchInterval === null ||
    producerSettingError('updatesPerBatch', updatesPerBatch) ||
    producerSettingError('batchInterval', batchInterval)
  ) {
    return null;
  }
  return configuredUpdateRate(updatesPerBatch, batchInterval);
}

@Component({
  selector: 'app-settings',
  imports: [DecimalPipe, ReactiveFormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
  host: { class: 'block flex-none' },
})
export class Settings {
  private readonly marketData = inject(MarketDataService);
  private readonly initialSettings = this.marketData.appliedSettings();

  protected readonly form = new FormGroup({
    instrumentCount: this.createControl('instrumentCount'),
    updatesPerBatch: this.createControl('updatesPerBatch'),
    batchInterval: this.createControl('batchInterval'),
  });

  protected readonly fields = FIELD_INFO.map((field) => {
    const control = this.form.controls[field.key];
    return {
      ...field,
      ...PRODUCER_SETTING_LIMITS[field.key],
      control,
      sliderValue: toSignal(
        control.valueChanges.pipe(
          filter((value): value is number => producerSettingError(field.key, value) === null),
        ),
        { initialValue: this.initialSettings[field.key] },
      ),
    };
  });

  private readonly draftChanges = this.form.valueChanges.pipe(map(() => this.form.getRawValue()));
  private readonly draft = toSignal(this.draftChanges, { initialValue: this.form.getRawValue() });

  readonly hasChanges = computed(
    () => !sameProducerSettings(this.draft(), this.marketData.appliedSettings()),
  );
  protected readonly isDefault = computed(() =>
    sameProducerSettings(this.draft(), DEFAULT_PRODUCER_SETTINGS),
  );
  protected readonly isApplying = this.marketData.isApplyingSettings;
  protected readonly isValid = computed(() => isValidProducerSettings(this.draft()));
  protected readonly canApply = computed(
    () =>
      this.isValid() &&
      !this.isApplying() &&
      (this.hasChanges() || this.marketData.status() === 'error'),
  );
  protected readonly formStatus = computed(() => {
    if (this.isApplying()) return 'Applying…';
    if (!this.isValid()) return 'Invalid settings';
    return this.hasChanges() ? 'Unsaved changes' : 'No changes';
  });
  protected readonly rate = toSignal(
    this.draftChanges.pipe(
      map(draftUpdateRate),
      distinctUntilChanged(),
      debounce((rate) => (rate === null ? of(null) : timer(RATE_PREVIEW_DELAY_MS))),
    ),
    { initialValue: draftUpdateRate(this.initialSettings) },
  );
  private readonly applyError = signal<string | null>(null);
  protected readonly errorMessage = computed(
    () => this.marketData.errorMessage() ?? this.applyError(),
  );

  protected moveSlider(field: (typeof this.fields)[number], event: Event): void {
    const slider = event.currentTarget as HTMLInputElement;
    const value = slider.valueAsNumber;
    // Keep both endpoints selectable even when the minimum is off the step grid.
    const snapped =
      value === field.min || value === field.max
        ? value
        : Math.round(value / field.sliderStep) * field.sliderStep;
    this.setSliderValue(field, slider, snapped);
  }

  protected stepSlider(field: (typeof this.fields)[number], event: KeyboardEvent): void {
    if (field.sliderStep === 1) return;
    const slider = event.currentTarget as HTMLInputElement;
    const position = slider.valueAsNumber / field.sliderStep;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowRight':
        event.preventDefault();
        this.setSliderValue(field, slider, (Math.floor(position) + 1) * field.sliderStep);
        break;
      case 'ArrowDown':
      case 'ArrowLeft':
        event.preventDefault();
        this.setSliderValue(field, slider, (Math.ceil(position) - 1) * field.sliderStep);
        break;
    }
  }

  private setSliderValue(
    field: (typeof this.fields)[number],
    slider: HTMLInputElement,
    value: number,
  ): void {
    const snapped = Math.min(field.max, Math.max(field.min, value));
    // The native range supports every integer so typed values remain exact.
    slider.valueAsNumber = snapped;
    field.control.markAsDirty();
    field.control.setValue(snapped);
  }

  protected validationMessage(field: (typeof this.fields)[number]): string | null {
    if (field.control.pristine && field.control.untouched) return null;

    switch (producerSettingError(field.key, this.draft()[field.key])) {
      case 'required':
        return 'Enter a value.';
      case 'finite':
        return 'Enter a finite number.';
      case 'integer':
        return 'Enter a whole number.';
      case 'range':
        return `Enter a value between ${field.min} and ${field.max}${field.unit ? ' ' + field.unit : ''}.`;
      default:
        return null;
    }
  }

  protected resetDraft(): void {
    this.applyError.set(null);
    this.form.reset(DEFAULT_PRODUCER_SETTINGS);
  }

  protected async apply(): Promise<void> {
    const settings = this.form.getRawValue();
    if (!this.canApply() || this.form.invalid || !isValidProducerSettings(settings)) return;

    this.applyError.set(null);
    try {
      await this.marketData.applySettings(settings);
    } catch (error) {
      this.applyError.set(
        error instanceof Error ? error.message : 'Could not apply producer settings.',
      );
    }
  }

  private createControl(key: ProducerSetting): FormControl<number | null> {
    return new FormControl<number | null>(this.initialSettings[key], (control) => {
      const error = producerSettingError(key, control.value);
      return error ? { [error]: true } : null;
    });
  }
}
