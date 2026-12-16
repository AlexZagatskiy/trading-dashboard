import {
  ApplicationConfig,
  DOCUMENT,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, type ViewTransitionInfo, withViewTransitions } from '@angular/router';
import { routes } from './app.routes';
import { MarketDataService } from './core/services/market-data.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withViewTransitions({
        skipInitialTransition: true,
        onViewTransitionCreated: configureRouteTransition,
      }),
    ),
    provideAppInitializer(() => inject(MarketDataService).start()),
  ],
};

function configureRouteTransition({ transition, from, to }: ViewTransitionInfo): void {
  const view = inject(DOCUMENT).defaultView;
  if (view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !transition.types) {
    transition.skipTransition();
    return;
  }

  const previous = from.firstChild?.routeConfig?.path;
  const next = to.firstChild?.routeConfig?.path;
  if (previous === 'dashboard' && next === 'settings') {
    transition.types.add('slide-left');
  } else if (previous === 'settings' && next === 'dashboard') {
    transition.types.add('slide-right');
  } else {
    transition.skipTransition();
  }
}
