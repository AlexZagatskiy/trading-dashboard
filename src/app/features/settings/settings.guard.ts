import type { CanDeactivateFn } from '@angular/router';
import type { Settings } from './settings';

export const canLeaveSettings: CanDeactivateFn<Settings> = (settings) =>
  !settings.hasChanges() ||
  window.confirm('Your settings changes have not been applied. Leave Settings?');
