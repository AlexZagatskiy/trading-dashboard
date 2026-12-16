import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { ProducerStatus } from '../../../core/models/market-data';

@Component({
  selector: 'app-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-header.html',
  styleUrl: './app-header.scss',
  host: { class: 'flex-none' },
})
export class AppHeader {
  readonly status = input.required<ProducerStatus>();
  protected readonly statusLabels: Record<ProducerStatus, string> = {
    initializing: 'Initializing',
    running: 'Running',
    paused: 'Paused',
    error: 'Error',
  };
}
