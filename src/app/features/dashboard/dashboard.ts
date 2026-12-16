import { JsonPipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MarketDataService } from '../../core/services/market-data.service';

@Component({
  selector: 'app-dashboard',
  imports: [JsonPipe, RouterLink],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard {
  private readonly marketData = inject(MarketDataService);
  protected readonly status = this.marketData.status;
  protected readonly errorMessage = this.marketData.errorMessage;
  protected readonly batch = this.marketData.latestBatch;
  protected readonly preview = computed(() => this.batch()?.updates.slice(0, 3));
}
