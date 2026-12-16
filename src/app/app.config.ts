import {
  ApplicationConfig,
  DOCUMENT,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withViewTransitions } from '@angular/router';
import { routes } from './app.routes';
import { MarketDataService } from './core/services/market-data.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withViewTransitions({
        skipInitialTransition: true,
        onViewTransitionCreated: ({ transition, from, to }) => {
          const previous = from.firstChild?.routeConfig?.path;
          const next = to.firstChild?.routeConfig?.path;
          const slideLeft = previous === 'dashboard' && next === 'settings';
          const slideRight = previous === 'settings' && next === 'dashboard';
          const window = inject(DOCUMENT).defaultView;

          if (
            (!slideLeft && !slideRight) ||
            !transition.types ||
            window?.matchMedia('(prefers-reduced-motion: reduce)').matches
          ) {
            transition.skipTransition();
            return;
          }

          transition.types.add(slideLeft ? 'slide-left' : 'slide-right');
        },
      }),
    ),
    provideAppInitializer(() => inject(MarketDataService).start()),
  ],
};
