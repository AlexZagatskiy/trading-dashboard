import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import type { InstrumentMetrics } from '../../../../core/models/market-data';
import { formatCurrency, formatVolume } from '../../metric-format';
import { MarketImbalance } from '../market-imbalance/market-imbalance';

@Component({
  selector: 'app-market-table',
  imports: [MarketImbalance],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './market-table.html',
  styleUrl: './market-table.scss',
  host: {
    class:
      'relative block min-h-0 overflow-auto rounded-(--radius) border border-(--border) bg-(--surface)',
    role: 'region',
    'aria-label': 'Market metrics table scroll area',
    tabindex: '0',
  },
})
export class MarketTable {
  readonly instruments = input.required<readonly InstrumentMetrics[]>();
  readonly producerRunId = input.required<number>();

  protected readonly rows = computed(() =>
    this.instruments().map((metrics) => ({
      instrument: metrics.instrument,
      detailId: `market-details-${encodeURIComponent(metrics.instrument)}`,
      lastPrice: formatCurrency(metrics.lastPriceCents),
      spread: formatCurrency(metrics.spreadCents),
      volume: formatVolume(metrics.volume),
      vwap: formatCurrency(metrics.vwapCents),
      imbalance: metrics.imbalance,
    })),
  );

  protected readonly expanded = linkedSignal({
    source: () => ({ instruments: this.instruments(), runId: this.producerRunId() }),
    computation: ({ instruments, runId }, previous): ReadonlySet<string> => {
      if (!previous || previous.source.runId !== runId) {
        return new Set();
      }
      if (!previous.value.size) {
        return previous.value;
      }
      return new Set(
        instruments.map(({ instrument }) => instrument).filter((id) => previous.value.has(id)),
      );
    },
  });

  protected toggle(instrument: string): void {
    this.expanded.update((current) => {
      const updated = new Set(current);
      if (!updated.delete(instrument)) {
        updated.add(instrument);
      }
      return updated;
    });
  }
}
