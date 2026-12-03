import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ResourceResponse, ServiceResponse } from '../core/api/models';
import { message } from '../core/data/resource';
import { ResourcesStore, overbookedText } from '../core/data/resources.store';
import { ServicesStore } from '../core/data/services.store';
import { longDateTime, toDate } from '../core/util/dates';
import { PnEmptyComponent, PnErrorComponent } from '../ui/controls';
import { ConfirmService } from '../ui/confirm.service';
import { PnDialogComponent } from '../ui/dialog.component';
import { PnNumberComponent } from '../ui/number.component';
import { ToastService } from '../ui/toast.service';

interface Use {
  application: boolean;
  processing: boolean;
  finish: boolean;
}

/** The three parts of a service with a pause (V140), as the app names them. */
export const SEGMENTS: { key: keyof Use; label: string }[] = [
  { key: 'application', label: 'Aplicación' },
  { key: 'processing', label: 'Pausa' },
  { key: 'finish', label: 'Final' },
];

/**
 * `/panel/ajustes/recursos` — `resources/resources_screen.dart` and its form
 * (V141): basins, irons, rooms. What there is a limited number of and every
 * appointment of the team shares.
 *
 * They are COUNTED, not assigned: the business says how many there are and
 * which services use them, and the server never gives more appointments at
 * once than units. Which basin each customer sits at is up to the salon.
 */
@Component({
  selector: 'app-panel-recursos',
  standalone: true,
  imports: [FormsModule, RouterLink, PnEmptyComponent, PnErrorComponent, PnDialogComponent, PnNumberComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="pn-main">
      <a class="pn-btn pn-btn--text pn-btn--sm back" routerLink="/panel/ajustes">
        <span class="material-symbols-rounded">arrow_back</span>Ajustes
      </a>

      <div class="pn-head">
        <div class="pn-head__text">
          <p class="pn-head__greet">
            ¿Para qué sirven? Por ejemplo, un lavado necesita un lavacabezas. Si apuntas cuántos tienes,
            nunca tendrás más lavados a la vez de los que caben.
          </p>
          <h1>Recursos</h1>
        </div>
        <div class="pn-head__actions">
          <button type="button" class="pn-btn pn-btn--primary" (click)="open(null)">
            <span class="material-symbols-rounded">add</span>
            Nuevo recurso
          </button>
        </div>
      </div>

      @if (store.list.error() && !store.list.isLoaded) {
        <section class="pn-card">
          <pn-error [text]="store.list.error()!" title="No se han podido cargar los recursos." (retry)="store.list.reload()" />
        </section>
      } @else if (store.list.loading() && !store.list.isLoaded) {
        <div class="pn-skeleton" style="height:72px"></div>
      } @else if (store.all().length === 0) {
        <section class="pn-card">
          <pn-empty icon="chair_alt" title="Sin recursos"
                    text="Si no añades ninguno, las citas solo dependen de quién está libre.">
            <button type="button" class="pn-btn pn-btn--primary" (click)="open(null)">Añadir un recurso</button>
          </pn-empty>
        </section>
      } @else {
        <section class="pn-group__body">
          @for (item of store.all(); track item.id) {
            <button type="button" class="pn-row rs" (click)="open(item)">
              <span class="rs__icon"><span class="material-symbols-rounded">chair_alt</span></span>
              <span class="pn-row__main">
                <span class="pn-row__title">{{ item.name }}</span>
                <span class="pn-row__sub">{{ summary(item) }}</span>
              </span>
              <span class="material-symbols-rounded pn-row__chev">arrow_forward_ios</span>
            </button>
          }
        </section>
      }
    </main>

    @if (editing() !== undefined) {
      <pn-dialog [title]="editing() ? 'Editar recurso' : 'Nuevo recurso'" (closed)="editing.set(undefined)">
        <div class="pn-fg">
          <div class="pn-fg__body">
            <label class="pn-fg__row">
              <span class="pn-fg__label">Nombre</span>
              <input class="pn-fg__input" type="text" name="name" maxlength="80" placeholder="Lavacabezas"
                     [(ngModel)]="form.name" />
            </label>
            <label class="pn-fg__row">
              <span class="pn-fg__label">Cuántos hay</span>
              <pn-number look="row" name="quantity" label="Cuántos hay" [min]="1" [max]="99" [step]="1"
                         [(ngModel)]="form.quantity" />
            </label>
          </div>
        </div>

        <div class="pn-fg">
          <p class="pn-fg__head">Qué servicios lo usan</p>
          <div class="pn-fg__body" role="group" aria-label="Qué servicios lo usan">
            @for (service of services.all(); track service.id) {
              <button type="button" class="pn-fg__choice" role="checkbox"
                      [attr.aria-checked]="!!form.uses[service.id]" (click)="toggle(service)">
                <span class="material-symbols-rounded">content_cut</span>
                <span class="pn-fg__choice-main"><span class="pn-fg__choice-title">{{ service.name }}</span></span>
                <span class="material-symbols-rounded pn-fg__tick">check</span>
              </button>
              @if (form.uses[service.id] && hasPause(service)) {
                <div class="pn-fg__row seg" role="group" [attr.aria-label]="'En qué parte de ' + service.name">
                  <span class="pn-fg__label">Se usa en</span>
                  <span class="seg__chips">
                    @for (segment of segments; track segment.key) {
                      <button type="button" class="pn-chip" [attr.aria-pressed]="form.uses[service.id]![segment.key]"
                              (click)="flip(service.id, segment.key)">{{ segment.label }}</button>
                    }
                  </span>
                </div>
              }
            }
          </div>
          <p class="pn-fg__foot">
            Mientras uno de estos servicios lo esté usando, cuenta como ocupado, haga quien haga la cita.
          </p>
        </div>

        @if (error(); as text) {
          <p class="pn-field__error" role="alert">{{ text }}</p>
        }

        @if (editing(); as current) {
          <div class="pn-fg danger">
            <div class="pn-fg__body">
              <button type="button" class="pn-fg__choice danger__btn" (click)="remove(current)">Eliminar recurso</button>
            </div>
          </div>
        }

        <ng-container dialogActions>
          <button type="button" class="pn-btn pn-btn--secondary" (click)="editing.set(undefined)">Cancelar</button>
          <button type="button" class="pn-btn pn-btn--primary" [disabled]="busy()" (click)="save()">
            @if (busy()) { <span class="pn-spinner"></span> } @else { Guardar }
          </button>
        </ng-container>
      </pn-dialog>
    }
  `,
  styles: [
    `
      :host { display: block; }
      .back { margin: 0 0 14px -12px; text-decoration: none; }
      .rs { align-items: center; width: 100%; border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
      .rs__icon {
        display: grid;
        place-items: center;
        width: 42px;
        height: 42px;
        flex: none;
        border-radius: 13px;
        background: var(--pn-field);
      }
      .rs__icon .material-symbols-rounded { font-size: 21px; }
      .seg { align-items: center; gap: 12px; }
      .seg__chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .danger__btn { color: var(--clr-danger); justify-content: center; }
    `,
  ],
})
export class RecursosComponent {
  readonly store = inject(ResourcesStore);
  readonly services = inject(ServicesStore);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);

  readonly segments = SEGMENTS;

  /** undefined = closed; null = creating; a resource = editing it. */
  readonly editing = signal<ResourceResponse | null | undefined>(undefined);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  form = { name: '', quantity: 1 as number | null, uses: {} as Record<number, Use | undefined> };

  private readonly withPause = computed(
    () => new Set(this.services.all().filter((s) => s.processingMinutes != null).map((s) => s.id)),
  );

  constructor() {
    void this.store.load();
    void this.services.load();
  }

  hasPause(service: ServiceResponse): boolean {
    return this.withPause().has(service.id);
  }

  /** «2 unidades · Lo usan: Mechas, Alisado». */
  summary(r: ResourceResponse): string {
    const units = r.quantity === 1 ? '1 unidad' : `${r.quantity} unidades`;
    const who = r.services.length === 0 ? 'Ningún servicio lo usa' : `Lo usan: ${r.services.map((s) => s.serviceName).join(', ')}`;
    return `${units} · ${who}`;
  }

  open(r: ResourceResponse | null): void {
    const uses: Record<number, Use | undefined> = {};
    for (const s of r?.services ?? []) {
      uses[s.serviceId] = { application: s.application, processing: s.processing, finish: s.finish };
    }
    this.form = { name: r?.name ?? '', quantity: r?.quantity ?? 1, uses };
    this.error.set(null);
    this.editing.set(r);
  }

  toggle(service: ServiceResponse): void {
    const uses = { ...this.form.uses };
    uses[service.id] = uses[service.id] ? undefined : { application: true, processing: true, finish: true };
    this.form = { ...this.form, uses };
    this.error.set(null);
  }

  flip(serviceId: number, key: keyof Use): void {
    const current = this.form.uses[serviceId];
    if (!current) return;
    this.form = { ...this.form, uses: { ...this.form.uses, [serviceId]: { ...current, [key]: !current[key] } } };
    this.error.set(null);
  }

  async save(): Promise<void> {
    const name = this.form.name.trim();
    const quantity = this.form.quantity ?? 0;
    if (!name) {
      this.error.set('Ponle un nombre.');
      return;
    }
    if (quantity < 1 || quantity > 99) {
      this.error.set('La cantidad tiene que ir de 1 a 99.');
      return;
    }
    const services = Object.entries(this.form.uses)
      .filter((entry): entry is [string, Use] => !!entry[1])
      .map(([id, use]) => ({ serviceId: Number(id), ...use }));
    // In a service with a pause, some part has to be marked: none uses nothing.
    if (services.some((s) => this.withPause().has(s.serviceId) && !s.application && !s.processing && !s.finish)) {
      this.error.set('En un servicio con pausa, marca en qué parte se usa.');
      return;
    }
    this.busy.set(true);
    try {
      const saved = await this.store.save(this.editing()?.id ?? null, { name, quantity, services });
      this.editing.set(undefined);
      this.toasts.show('Recurso guardado');
      await warnOverbooked(this.confirm, saved);
    } catch (cause) {
      this.error.set(message(cause));
    } finally {
      this.busy.set(false);
    }
  }

  async remove(r: ResourceResponse): Promise<void> {
    const answer = await this.confirm.ask({
      title: 'Eliminar recurso',
      message: `«${r.name}» dejará de limitar las citas. Las que ya tienes no cambian.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!answer.ok) return;
    try {
      await this.store.remove(r.id);
      this.editing.set(undefined);
      this.toasts.show('Recurso eliminado');
    } catch {
      this.toasts.error('No se ha podido eliminar.');
    }
  }
}

/** The «there are appointments that do not fit» notice. They are kept; the owner has to know. */
export async function warnOverbooked(confirm: ConfirmService, r: ResourceResponse): Promise<void> {
  const text = overbookedText(r, (iso) => longDateTime(toDate(iso)));
  if (!text) return;
  await confirm.ask({ title: 'Hay citas que no caben', message: text, confirmLabel: 'Entendido', cancelLabel: 'Cerrar' });
}
