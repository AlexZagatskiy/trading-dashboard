import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-settings',
  imports: [RouterLink],
  template: `
    <main class="mx-auto max-w-3xl px-4 py-8 sm:px-8">
      <a class="nav-link" routerLink="/dashboard">← Dashboard</a>
      <h1 class="mt-6 text-3xl font-semibold">Settings</h1>
      <p class="mt-3 text-slate-600">Producer settings will be available in a later phase.</p>
    </main>
  `,
})
export class Settings {}
