import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ProducerSettings } from '../../../../core/models/market-data';
import { configuredUpdateRate } from '../../../../core/models/producer-settings';

@Component({
  selector: 'app-dashboard-footer',
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-footer.html',
  styleUrl: './dashboard-footer.scss',
  host: { class: 'block flex-none' },
})
export class DashboardFooter {
  readonly settings = input.required<Readonly<ProducerSettings>>();
  protected readonly rate = computed(() => {
    const { updatesPerBatch, batchInterval } = this.settings();
    return configuredUpdateRate(updatesPerBatch, batchInterval);
  });
}
