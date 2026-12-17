import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ProducerStatus } from '../../../core/models/market-data';

const STATUS_LABELS: Record<ProducerStatus, string> = {
  initializing: 'Initializing',
  running: 'Running',
  paused: 'Paused',
  error: 'Error',
};

@Component({
  selector: 'app-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-header.html',
  styleUrl: './app-header.scss',
})
export class AppHeader {
  readonly status = input.required<ProducerStatus>();

  protected readonly statusLabel = computed(() => STATUS_LABELS[this.status()]);
}
