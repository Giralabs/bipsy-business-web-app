import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ServicesStore } from '../core/data/services.store';
import { TeamStore } from '../core/data/team.store';
import { AuthService } from '../core/auth/auth.service';
import { ServiceMode, ServiceResponse, SlotGrid, VariablePriceMoment } from '../core/api/models';
import { euroRange } from '../agenda/final-price';
import { duration as durationText, price } from '../core/util/format';
import { PnEmptyComponent, PnSwitchComponent } from '../ui/controls';
import { PnDialogComponent } from '../ui/dialog.component';
import { PnNumberComponent } from '../ui/number.component';
import { PnPhotoPickerComponent } from '../ui/photo-picker.component';
import { ConfirmService } from '../ui/confirm.service';
import { ToastService } from '../ui/toast.service';
import { Api } from '../core/api/api';
import { PnServiceHoursComponent } from './service-hours.component';
import { BandsByDay, flattenBands, groupWindows, hhmm } from './service-hours';
import { Pause, fitPause, pauseFits, suggestedPause } from './processing-time';
import { ResourcesStore } from '../core/data/resources.store';
import { message } from '../core/data/resource';
import { ResourceUse } from '../core/api/models';
import { SEGMENTS, warnOverbooked } from '../ajustes/recursos.component';

/**
 * «Dónde se presta», with the labels the app uses when the subject is ONE
 * service and not the business (`servicePlaceLabel` in `service_mode_sheet.dart`).
 */
export const SERVICE_PLACES: { id: ServiceMode; title: string; sub: string; icon: string }[] = [
  { id: 'AT_BUSINESS', title: 'En mi local', sub: 'El cliente viene a tu establecimiento', icon: 'storefront' },
  { id: 'AT_CUSTOMER', title: 'Solo a domicilio', sub: 'Te desplazas a donde esté el cliente', icon: 'directions_car' },
  { id: 'BOTH', title: 'En local y domicilio', sub: 'El cliente elige al reservar', icon: 'swap_horiz' },
];

/** Two words for a row or a summary (`serviceModeShortLabel`). */
export const SERVICE_MODE_SHORT: Record<ServiceMode, string> = {
  AT_BUSINESS: 'Mi local',
  AT_CUSTOMER: 'A domicilio',
  BOTH: 'A domicilio / mi local',
};

/** The server's cap for the home surcharge (`MAX_HOME_SURCHARGE_CENTS`), in euros. */
const MAX_SURCHARGE_EUROS = 200;

/**
 * `/panel/servicios` — the catalogue, ported from `services_screen.dart` and
 * `service_form_screen.dart`.
 *
 * The order is the one customers see on the public page, so it is editable
 * here. The app does it by long-pressing and dragging; on a desk the arrows
 * are faster and survive a keyboard.
 */
@Component({
  selector: 'app-panel-servicios',
  standalone: true,
  imports: [
    FormsModule,
    PnEmptyComponent,
    PnSwitchComponent,
    PnDialogComponent,
    PnPhotoPickerComponent,
    PnServiceHoursComponent,
    PnNumberComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './servicios.component.html',
  styleUrl: './servicios.component.css',
})
export class ServiciosComponent {
  readonly store = inject(ServicesStore);
  readonly resources = inject(ResourcesStore);
  readonly segments = SEGMENTS;
  readonly team = inject(TeamStore);
  readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);

  readonly price = price;
  readonly durationText = durationText;

  private readonly api = inject(Api);

  readonly editing = signal<ServiceResponse | null>(null);
  readonly creating = signal(false);
  readonly busy = signal(false);
  readonly uploading = signal(false);
  readonly hoursError = signal<string | null>(null);
  readonly surchargeError = signal<string | null>(null);
  readonly priceError = signal<string | null>(null);

  /** When a variable price gets set (V137). The app's texts, both options at sight. */
  readonly priceMoments: { id: VariablePriceMoment; icon: string; title: string; sub: string }[] = [
    {
      id: 'ON_ACCEPT',
      icon: 'task_alt',
      title: 'Al aceptar',
      sub: 'Estas citas te llegarán siempre para aceptarlas, aunque aceptes solas las demás: al aceptar pones el precio.',
    },
    {
      id: 'ON_ARRIVAL',
      icon: 'storefront',
      title: 'Al llegar',
      sub: 'Pondrás el precio al cobrar la cita, cuando ya sepas lo que has hecho.',
    },
  ];

  /** The list's price: «25,00 €» or «20–35 €». */
  servicePrice(service: ServiceResponse): string {
    return service.priceType === 'VARIABLE' && service.priceMax != null
      ? euroRange(Math.round(service.price * 100), Math.round(service.priceMax * 100))
      : this.price(service.price);
  }

  readonly places = SERVICE_PLACES;
  readonly modeShort = SERVICE_MODE_SHORT;

  form = {
    name: '',
    description: '',
    price: null as number | null,
    duration: 30,
    workerIds: [] as number[],
    /**
     * Where this service is given. It is what the owner CHOSE
     * (`serviceModeIntent`), not what is in force: with a business that only
     * does one thing it is saved anyway and applies again the day it does both.
     */
    serviceMode: 'AT_BUSINESS' as ServiceMode,
    /** Home surcharge in euros; empty = costs the same as at the venue. */
    surcharge: null as number | null,
    /** Variable price (V137): `price` is then the minimum and this the maximum. */
    variable: false,
    priceMax: null as number | null,
    priceMoment: 'ON_ARRIVAL' as VariablePriceMoment,
    /** The pause inside the service (V140), or null without one. */
    pause: null as Pause | null,
    /** What it uses of the business's resources (V141). */
    uses: [] as ResourceUse[],
    /** «Solo a ciertas horas»: off means «whenever the shop is open». */
    onlySomeHours: false,
    bands: {} as BandsByDay,
  };

  /**
   * The shop's own start times per weekday (`GET /businesses/me/slot-grid`).
   * A band is picked from these, never typed: a band that starts at a time
   * the shop does not offer would do nothing.
   */
  readonly slotGrid = signal<SlotGrid>({});

  /** Foto elegida antes de que el servicio exista: se sube tras crearlo. */
  private pendingPhoto: File | null = null;

  /** What the service used when opened: saving only touches it if it changed. */
  private initialUses: ResourceUse[] = [];
  /**
   * Whether `form.uses` came from loaded resources. If they could not be
   * read, the list is empty only because it is unknown, and saving it would
   * unlink every resource the service had: then the links are not sent.
   */
  private usesKnown = true;

  /** The inline «Nuevo recurso» form, or null while closed. */
  newResource: { name: string; quantity: number | null } | null = null;
  readonly creatingResource = signal(false);

  constructor() {
    void this.resources.load();
    void this.store.load();
    void this.team.load();
    void this.loadGrid();
  }

  /** A failed grid is not fatal: the editor says so and the rest still saves. */
  private async loadGrid(): Promise<void> {
    try {
      const grid = await this.api.get<Record<string, string[]>>('/businesses/me/slot-grid');
      const trimmed: SlotGrid = {};
      for (const [day, times] of Object.entries(grid ?? {})) {
        trimmed[day as keyof SlotGrid] = (times ?? []).map(hhmm);
      }
      this.slotGrid.set(trimmed);
    } catch {
      this.slotGrid.set({});
    }
  }

  readonly step = computed(() => this.auth.profile()?.slotMinutes ?? 15);

  readonly open = computed(() => this.creating() || this.editing() !== null);

  /**
   * Where the business attends. Only one that does both things shares out its
   * catalogue, so only then can a service choose — and only then does the
   * list say where each one is given.
   */
  readonly businessMode = computed<ServiceMode>(() => this.auth.profile()?.serviceMode ?? 'AT_BUSINESS');
  readonly canChoosePlace = computed(() => this.businessMode() === 'BOTH');

  /**
   * Whether this service, as the form stands right now, goes to the
   * customer's home. The surcharge only means something then.
   */
  get travels(): boolean {
    const business = this.businessMode();
    return (business === 'BOTH' ? this.form.serviceMode : business) !== 'AT_BUSINESS';
  }

  /** The list reads the mode IN FORCE: it is what the customer is offered. */
  placeOf(service: ServiceResponse): string | null {
    const mode = service.serviceMode ?? 'AT_BUSINESS';
    return this.canChoosePlace() && mode !== 'AT_BUSINESS' ? SERVICE_MODE_SHORT[mode] : null;
  }

  setPlace(mode: ServiceMode): void {
    this.form.serviceMode = mode;
    this.surchargeError.set(null);
  }

  workersOf(service: ServiceResponse): string {
    if (service.workerIds.length === 0) return 'Sin personal';
    if (this.auth.isAutonomous()) return 'Tú';
    const names = service.workerIds
      .map((id) => this.team.byId(id)?.name.split(' ')[0])
      .filter(Boolean);
    return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  }

  startCreate(): void {
    this.form = {
      name: '',
      description: '',
      price: null,
      duration: this.step() * 2,
      workerIds: [],
      serviceMode: this.businessMode(),
      surcharge: null,
      variable: false,
      priceMax: null,
      priceMoment: 'ON_ARRIVAL',
      pause: null,
      uses: [],
      onlySomeHours: false,
      bands: {},
    };
    this.initialUses = [];
    this.usesKnown = true;
    this.newResource = null;
    this.pendingPhoto = null;
    this.hoursError.set(null);
    this.surchargeError.set(null);
    this.priceError.set(null);
    this.creating.set(true);
  }

  /**
   * Turning the switch off sends `timeWindows: []` — the backend reads an
   * empty list as «no restriction». The bands stay in memory so turning it
   * back on does not lose the work, exactly as `didUpdateWidget` does.
   */
  setOnlySomeHours(on: boolean): void {
    this.form.onlySomeHours = on;
    if (!on) this.hoursError.set(null);
  }

  /**
   * En edición la foto sube al momento; al crear no hay id todavía, así que se
   * guarda y se sube justo después de guardar el servicio.
   */
  async pickPhoto(file: File): Promise<void> {
    const service = this.editing();
    if (!service) {
      this.pendingPhoto = file;
      return;
    }
    this.uploading.set(true);
    try {
      await this.api.upload(`/services/${service.id}/image`, file);
      await this.store.services.reload();
      this.editing.set(this.store.byId(service.id) ?? null);
      this.toasts.show('Foto subida');
    } catch {
      this.toasts.error('No se ha podido subir la foto.');
    } finally {
      this.uploading.set(false);
    }
  }

  async removePhoto(service: ServiceResponse): Promise<void> {
    try {
      await this.api.delete(`/services/${service.id}/image`);
      await this.store.services.reload();
      this.editing.set(this.store.byId(service.id) ?? null);
    } catch {
      this.toasts.error('No se ha podido quitar la foto.');
    }
  }

  async startEdit(service: ServiceResponse): Promise<void> {
    // What the service uses comes from the resources, which load on their
    // own: opened before they arrive, the list would read as «none».
    await this.resources.load();
    const usesKnown = this.resources.list.isLoaded;
    if (!usesKnown) {
      this.toasts.error('No se han podido cargar los recursos: el servicio se guarda sin tocarlos.');
    }
    const bands = groupWindows(service.timeWindows);
    this.form = {
      name: service.name,
      description: service.description ?? '',
      price: service.price,
      duration: service.duration,
      workerIds: [...service.workerIds],
      // The intent, not the mode in force. Without the field — a backend older
      // than V93 — the venue, which is what everybody did before.
      serviceMode: service.serviceModeIntent ?? 'AT_BUSINESS',
      surcharge: service.homeSurchargeCents ? service.homeSurchargeCents / 100 : null,
      variable: service.priceType === 'VARIABLE',
      priceMax: service.priceType === 'VARIABLE' ? (service.priceMax ?? null) : null,
      priceMoment: service.variablePriceMoment ?? 'ON_ARRIVAL',
      pause:
        service.processingStartMinutes != null && service.processingMinutes != null
          ? { start: service.processingStartMinutes, minutes: service.processingMinutes }
          : null,
      uses: usesKnown ? this.resources.usesOf(service.id) : [],
      onlySomeHours: (service.timeWindows?.length ?? 0) > 0,
      bands,
    };
    this.initialUses = this.form.uses.map((u) => ({ ...u }));
    this.usesKnown = usesKnown;
    this.newResource = null;
    this.hoursError.set(null);
    this.surchargeError.set(null);
    this.priceError.set(null);
    this.editing.set(service);
  }

  close(): void {
    this.creating.set(false);
    this.editing.set(null);
  }

  toggleWorker(id: number): void {
    this.form.workerIds = this.form.workerIds.includes(id)
      ? this.form.workerIds.filter((item) => item !== id)
      : [...this.form.workerIds, id];
  }

  /** Durations move in slot steps: anything else cannot be offered anyway. */
  bumpDuration(delta: number): void {
    this.form.duration = Math.max(this.step(), this.form.duration + delta * this.step());
    // The pause follows: a shorter service with the old pause would be refused on saving.
    if (this.form.pause) this.form.pause = fitPause(this.form.pause, this.form.duration, this.step());
  }

  /**
   * The pause only means something at the venue: at the customer's home the
   * professional cannot see anyone else while the dye sets (V140).
   */
  get atVenue(): boolean {
    return !this.travels;
  }

  get pauseFits(): boolean {
    return pauseFits(this.form.duration, this.step());
  }

  setPause(on: boolean): void {
    this.form.pause = on ? suggestedPause(this.form.duration, this.step()) : null;
  }

  /** Moves the start or the length of the pause one slot, keeping work before and after. */
  bumpPause(field: keyof Pause, delta: number): void {
    const pause = this.form.pause;
    if (!pause) return;
    const step = this.step();
    const next = { ...pause, [field]: pause[field] + delta * step };
    if (next.start < step || next.minutes < step || next.start + next.minutes + step > this.form.duration) return;
    this.form.pause = next;
  }

  canBumpPause(field: keyof Pause, delta: number): boolean {
    const pause = this.form.pause;
    if (!pause) return false;
    const step = this.step();
    const value = pause[field] + delta * step;
    const other = field === 'start' ? pause.minutes : pause.start;
    return value >= step && value + other + step <= this.form.duration;
  }

  /** «Trabajas 1 h, pausa de 2 h y 1 h para terminar.» */
  pauseSummary(pause: Pause): string {
    const finish = this.form.duration - pause.start - pause.minutes;
    return `Trabajas ${durationText(pause.start)}, pausa de ${durationText(pause.minutes)} y ${durationText(finish)} para terminar.`;
  }

  // ----- Resources (V141) -----

  resourceName(id: number): string {
    const r = this.resources.byId(id);
    return r ? `${r.name} · ${r.quantity === 1 ? '1 unidad' : `${r.quantity} unidades`}` : '';
  }

  /** The business's resources this service does not use yet. */
  get freeResources() {
    const used = new Set(this.form.uses.map((u) => u.resourceId));
    return this.resources.all().filter((r) => !used.has(r.id));
  }

  addResource(id: number): void {
    this.form.uses = [...this.form.uses, { resourceId: id, application: true, processing: true, finish: true }];
  }

  removeResource(id: number): void {
    this.form.uses = this.form.uses.filter((u) => u.resourceId !== id);
  }

  flipSegment(id: number, key: 'application' | 'processing' | 'finish'): void {
    this.form.uses = this.form.uses.map((u) => (u.resourceId === id ? { ...u, [key]: !u[key] } : u));
  }

  /** Creates a resource without leaving the service, and uses it straight away. */
  async createResource(): Promise<void> {
    const draft = this.newResource;
    if (!draft || !draft.name.trim() || !draft.quantity || draft.quantity < 1) {
      this.toasts.error('Pon un nombre y cuántos hay.');
      return;
    }
    this.creatingResource.set(true);
    try {
      const created = await this.resources.save(null, { name: draft.name.trim(), quantity: draft.quantity });
      this.addResource(created.id);
      this.newResource = null;
    } catch {
      this.toasts.error('No se ha podido crear el recurso.');
    } finally {
      this.creatingResource.set(false);
    }
  }

  /** Saves what the service uses, if it changed, and warns about appointments that no longer fit. */
  private async saveUses(serviceId: number): Promise<void> {
    if (!this.usesKnown) return;
    if (JSON.stringify(this.form.uses) === JSON.stringify(this.initialUses)) return;
    const touched = await this.resources.setForService(serviceId, this.form.uses);
    const over = touched.find((r) => (r.overbookedMoments ?? 0) > 0);
    if (over) await warnOverbooked(this.confirm, over);
  }

  /** The list says it only where it applies. */
  hasPause(service: ServiceResponse): boolean {
    return service.processingMinutes != null && (service.serviceMode ?? 'AT_BUSINESS') === 'AT_BUSINESS';
  }

  async save(): Promise<void> {
    if (!this.form.name.trim() || this.form.price == null) {
      this.toasts.error('Pon al menos un nombre y un precio.');
      return;
    }
    // `timeWindows` always travels: an empty list is how the restriction is
    // lifted, while leaving the field out would mean «don't touch it».
    const timeWindows = this.form.onlySomeHours ? flattenBands(this.form.bands) : [];
    if (this.form.onlySomeHours && timeWindows.length === 0) {
      this.hoursError.set('Pon al menos una franja, o desactiva «Solo a ciertas horas».');
      return;
    }
    this.hoursError.set(null);
    // The server refuses a range upside down; said here, before the trip.
    if (this.form.variable && (this.form.priceMax == null || this.form.priceMax <= this.form.price)) {
      this.priceError.set(
        this.form.priceMax == null ? 'Indica el precio máximo.' : 'El máximo tiene que ser mayor que el mínimo.',
      );
      return;
    }
    this.priceError.set(null);
    // In a service with a pause, each resource is used in some part (V141).
    if (this.form.pause && this.form.uses.some((u) => !u.application && !u.processing && !u.finish)) {
      this.toasts.error('En un servicio con pausa, marca en qué parte se usa cada recurso.');
      return;
    }
    // Zero when it does not travel: keeping an amount that will not be
    // charged only raises doubts when the service is opened again.
    const surcharge = this.travels ? (this.form.surcharge ?? 0) : 0;
    if (!Number.isFinite(surcharge) || surcharge < 0) {
      this.surchargeError.set('Precio no válido.');
      return;
    }
    // The server's own cap, said before saving and not after.
    if (surcharge > MAX_SURCHARGE_EUROS) {
      this.surchargeError.set('Como mucho 200 €.');
      return;
    }
    this.surchargeError.set(null);
    this.busy.set(true);
    let wasNew = false;
    try {
      const payload = {
        name: this.form.name.trim(),
        description: this.form.description.trim() || null,
        price: this.form.price,
        duration: this.form.duration,
        workerIds: this.form.workerIds,
        timeWindows,
        // Both always travel, as in the app: on update null would mean
        // «don't touch», and 0 is how a surcharge is removed.
        serviceMode: this.form.serviceMode,
        homeSurchargeCents: Math.round(surcharge * 100),
        // Always sent: absent means «leave it», and a range could never go
        // back to a fixed price (V137).
        ...(this.form.variable
          ? { priceType: 'VARIABLE' as const, priceMax: this.form.priceMax, variablePriceMoment: this.form.priceMoment }
          : { priceType: 'FIXED' as const }),
        // V140. Only while the form shows it: hidden (a home service), the
        // stored pause is left alone and applies again if it goes back to the venue.
        ...(this.atVenue
          ? this.form.pause
            ? { processingStartMinutes: this.form.pause.start, processingMinutes: this.form.pause.minutes }
            : this.editing()
              ? { processingMinutes: 0 }
              : {}
          : {}),
      };
      let current = this.editing();
      if (current) {
        await this.store.update(current.id, payload);
      } else {
        current = await this.store.create(payload);
        wasNew = true;
        // From here on it is an edit: if what follows fails, saving again
        // updates this service instead of creating a second one.
        this.creating.set(false);
        this.editing.set(current);
      }
      await this.saveUses(current.id);
      if (this.pendingPhoto) {
        await this.api.upload(`/services/${current.id}/image`, this.pendingPhoto);
        this.pendingPhoto = null;
        await this.store.services.reload();
      }
      this.close();
      this.toasts.show(wasNew ? 'Servicio creado' : 'Servicio guardado');
    } catch (cause) {
      // The server's reason when there is one (the pause, the interval…):
      // «check your connection» sent people looking in the wrong place.
      this.toasts.error(message(cause));
    } finally {
      this.busy.set(false);
    }
  }

  async setActive(service: ServiceResponse, active: boolean): Promise<void> {
    try {
      await this.store.setActive(service.id, active);
    } catch {
      this.toasts.error('No se ha podido cambiar.');
    }
  }

  async move(service: ServiceResponse, direction: -1 | 1): Promise<void> {
    const ids = this.store.all().map((item) => item.id);
    const index = ids.indexOf(service.id);
    const target = index + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      await this.store.reorder(ids);
    } catch {
      this.toasts.error('No se ha podido cambiar el orden.');
    }
  }

  async remove(service: ServiceResponse): Promise<void> {
    const answer = await this.confirm.ask({
      title: 'Eliminar servicio',
      message: `«${service.name}» dejará de poder reservarse. Las citas que ya tengas siguen en pie.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!answer.ok) return;
    try {
      await this.store.remove(service.id);
      this.close();
      this.toasts.show('Servicio eliminado');
    } catch {
      this.toasts.error('No se ha podido eliminar.');
    }
  }
}
