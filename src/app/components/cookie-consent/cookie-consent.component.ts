import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AnalyticsService } from '../../shared/analytics';

/**
 * The analytics cookie question, bottom right, while it has no answer; once
 * answered nothing is left. When the maintenance badge is in the same corner
 * (`raised`), it sits on top of it.
 *
 * The two buttons look the same on purpose (the AEPD wants «no» as easy as
 * «yes»); until «Aceptar», nothing from Google loads.
 */
@Component({
  selector: 'app-cookie-consent',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (analytics.needsChoice()) {
      <aside class="consent" [class.consent--raised]="raised" aria-label="Cookies de análisis" role="status">
        <p class="consent__text">
          <strong>¿Aceptas cookies de análisis?</strong> Solo para saber qué páginas se visitan.
          <a routerLink="/legal/cookies">Más información</a>
        </p>
        <div class="consent__actions">
          <button type="button" class="btn btn--subtle btn--sm" (click)="analytics.reject()">Rechazar</button>
          <button type="button" class="btn btn--subtle btn--sm" (click)="analytics.accept()">Aceptar</button>
        </div>
      </aside>
    }
  `,
  styles: [
    `
      /* Below the dialogs (100), above the drawer (90), like the maintenance badge. */
      .consent {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 94;
        width: 320px;
        max-width: calc(100% - 32px);
        padding: 16px;
        border-radius: 16px;
        background: var(--clr-surface);
        color: var(--clr-text);
        box-shadow: var(--shadow-pop);
        font-family: var(--ff);
        animation: consent-in 0.2s ease-out;
      }
      .consent--raised { bottom: 60px; }
      .consent__text { margin: 0; font-size: 0.8125rem; line-height: 1.5; color: var(--clr-text-2); }
      .consent__text strong { color: var(--clr-text); font-weight: 800; }
      .consent__text a { color: var(--clr-text); font-weight: 700; }
      .consent__actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
      /* Phones: the full width, not a 320px card hanging off the right edge */
      @media (max-width: 480px) { .consent { width: calc(100vw - 32px); } }
      @keyframes consent-in {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: none; }
      }
      @media (prefers-reduced-motion: reduce) { .consent { animation: none; } }
    `,
  ],
})
export class CookieConsentComponent {
  /** The maintenance badge is in the same corner. */
  @Input() raised = false;

  readonly analytics = inject(AnalyticsService);
}
