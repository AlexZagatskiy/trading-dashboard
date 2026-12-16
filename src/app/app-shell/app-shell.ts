import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { MarketDataService } from '../core/services/market-data.service';
import { AppHeader } from '../shared/components/app-header/app-header';

@Component({
  selector: 'app-root',
  imports: [AppHeader, RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-shell.html',
  host: { class: 'flex h-dvh min-h-100 flex-col' },
})
export class AppShell {
  protected readonly status = inject(MarketDataService).status;
}
