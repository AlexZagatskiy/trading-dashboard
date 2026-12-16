import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MarketDataService } from '../../core/services/market-data.service';
import { DashboardFooter } from './components/dashboard-footer/dashboard-footer';
import { MarketTable } from './components/market-table/market-table';

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, MarketTable, DashboardFooter],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard.html',
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class Dashboard {
  private readonly marketData = inject(MarketDataService);

  protected readonly status = this.marketData.status;
  protected readonly errorMessage = this.marketData.errorMessage;
  protected readonly instruments = this.marketData.metrics;
  protected readonly settings = this.marketData.appliedSettings;
  protected readonly producerRunId = this.marketData.producerRunId;

  protected readonly canToggle = computed(
    () =>
      !this.marketData.isChangingStatus() &&
      (this.status() === 'running' || this.status() === 'paused'),
  );

  protected toggleProducer(): void {
    if (this.status() === 'running') {
      this.marketData.pause();
    } else if (this.status() === 'paused') {
      this.marketData.resume();
    }
  }
}
