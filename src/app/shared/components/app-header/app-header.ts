import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { ProducerStatus } from '../../../core/models/market-data';
import { interval, tap } from 'rxjs';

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
  counter = 1;
  counterS = signal(1);
  constructor() {
    interval().pipe(tap(() => {
      this.counter++;
      // this.counterS.update((c) => c + 1);
    })).subscribe()
  }
}
