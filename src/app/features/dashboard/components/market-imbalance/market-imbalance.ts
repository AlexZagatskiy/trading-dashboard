import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { formatImbalance } from '../../metric-format';

@Component({
  selector: 'app-market-imbalance',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './market-imbalance.html',
  styleUrl: './market-imbalance.scss',
})
export class MarketImbalance {
  readonly value = input.required<number | null>();
  protected readonly formatted = computed(() => formatImbalance(this.value()));
}
