import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AvailabilitySlot, BookingResponse, CollectStatus } from '../core/api/models';
import { PnDateComponent } from '../ui/date.component';
import { message } from '../core/data/resource';
import {
  STATE_LOOK,
  addressLine,
  canCancel,
  canCollect,
  canConfirm,
  canMarkNoShow,
  confirmDeadlineText,
  durationMinutes,
  isAtHome,
  isForSomeoneElse,
  isGuest,
  mapsHref,
  stateOf,
  whoAttends,
} from '../core/agenda/booking-state';
import { addDays, dayKey, hhmm, longDateTime, toDate } from '../core/util/dates';
import { duration as durationText, money } from '../core/util/format';
import { AgendaStore } from '../core/data/agenda.store';
import { AuthService } from '../core/auth/auth.service';
import { TeamStore } from '../core/data/team.store';
import { CollectBookingDialogComponent } from './collect-booking-dialog.component';
import { PnDialogComponent } from '../ui/dialog.component';
import { ConfirmService } from '../ui/confirm.service';
import { askFinalPrice, bookingPriceLabel, needsPriceToConfirm } from './final-price';
import { fitPause, pauseFits, suggestedPause } from '../servicios/processing-time';
import { serverReason, errorCode, RESOURCE_UNAVAILABLE } from '../core/data/resource';
import { PnSwitchComponent } from '../ui/controls';
import { ToastService } from '../ui/toast.service';
import { pauseLabel } from '../core/agenda/pause';

/**
 * Everything you can do with one appointment.
 *
 * The app splits this in two: tapping the card opens a read-only sheet, and
 * tapping the colour stripe opens an action sheet. On a desk there is room for
 * one dialog with both, which also removes the «where do I tap?» problem the
 * legend has to explain in the app.
 *
 * The app's action sheet also offers banning; the panel does that from the
 * customer's card, so a guest (no account) needs nothing hidden here — only
 * the block that says why there is no chat or charge.
 *
 * Reassigning is here too. In the app it only exists inside the absence
 * conflict resolver, but the endpoint is the same and from a desk it is the
 * natural fix when someone calls in sick.
 */
@Component({
  selector: 'app-booking-dialog',
  standalone: true,
  imports: [PnDialogComponent, CollectBookingDialogComponent, FormsModule, PnDateComponent, PnSwitchComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './booking-dialog.component.html',
  styleUrl: './booking-dialog.component.css',
})
export class BookingDialogComponent {
  @Input({ required: true }) booking!: BookingResponse;
  @Output() closed = new EventEmitter<void>();

  private readonly agenda = inject(AgendaStore);
  private readonly confirmService = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  readonly team = inject(TeamStore);
  readonly auth = inject(AuthService);

  readonly busy = signal(false);
  readonly reassigning = signal(false);
  readonly candidates = signal<{ id: number; name: string }[]>([]);
  readonly collecting = signal(false);

  // ----- Ajustar tiempos (V141) -----

  /** The inline form to change this appointment's duration and pause, or null. */
  adjust: { duration: number; pause: { start: number; minutes: number } | null } | null = null;

  get step(): number {
    return this.booking.slotMinutes ?? 15;
  }

  /** Same rule as the server: alive, not over, no time change pending; a worker only theirs. */
  get canAdjust(): boolean {
    const b = this.booking;
    const alive = b.status === 'PENDING' || b.status === 'CONFIRMED' || b.status === 'AWAITING_CUSTOMER';
    const mine = this.auth.isBusiness() || b.workerId === this.auth.profile()?.id;
    return alive && !b.changeProposal && toDate(b.endDateTime).getTime() > Date.now() && mine;
  }

  durationLabel(minutes: number): string {
    return durationText(minutes);
  }

  startAdjust(): void {
    const b = this.booking;
    const start = toDate(b.startDateTime).getTime();
    const minutes = (iso: string) => Math.round((toDate(iso).getTime() - start) / 60_000);
    this.adjust = {
      duration: minutes(b.endDateTime),
      pause:
        b.processingStart && b.processingEnd
          ? { start: minutes(b.processingStart), minutes: minutes(b.processingEnd) - minutes(b.processingStart) }
          : null,
    };
  }

  /** At the venue only: at a home visit nobody else can be seen meanwhile. */
  get canPause(): boolean {
    return this.booking.servicePlace !== 'AT_CUSTOMER';
  }

  bumpDuration(delta: number): void {
    const a = this.adjust;
    if (!a) return;
    const next = a.duration + delta * this.step;
    if (next < this.step || next > 480) return;
    a.duration = next;
    // The pause follows, like in the service form.
    if (a.pause) a.pause = fitPause(a.pause, next, this.step);
  }

  togglePause(on: boolean): void {
    if (!this.adjust) return;
    this.adjust.pause = on ? suggestedPause(this.adjust.duration, this.step) : null;
  }

  bumpPause(field: 'start' | 'minutes', delta: number): void {
    const a = this.adjust;
    if (!a?.pause) return;
    const next = { ...a.pause, [field]: a.pause[field] + delta * this.step };
    if (next.start < this.step || next.minutes < this.step || next.start + next.minutes + this.step > a.duration) return;
    a.pause = next;
  }

  pauseFitsNow(): boolean {
    return !!this.adjust && pauseFits(this.adjust.duration, this.step);
  }

  async saveAdjust(ignoreResources = false): Promise<void> {
    const a = this.adjust;
    if (!a || this.busy()) return;
    this.busy.set(true);
    try {
      await this.agenda.adjustTimes(this.booking.id, a.duration, a.pause, ignoreResources);
      this.toasts.show('Tiempos ajustados');
      this.closed.emit();
    } catch (cause) {
      const text = serverReason(cause) || 'No se han podido ajustar los tiempos.';
      this.busy.set(false);
      // A resource is missing and it is the owner: they can do it anyway.
      if (!ignoreResources && this.auth.isBusiness() && errorCode(cause) === RESOURCE_UNAVAILABLE) {
        const answer = await this.confirmService.ask({
          title: 'Falta un recurso',
          message: text,
          confirmLabel: 'Ajustarla igualmente',
        });
        if (answer.ok) await this.saveAdjust(true);
        return;
      }
      this.toasts.error(text);
    } finally {
      this.busy.set(false);
    }
  }

  get canCollect(): boolean {
    return canCollect(this.booking);
  }

  /** The agenda behind moves now, and going back here has to tell the same. */
  onCollectChanged(status: CollectStatus): void {
    this.booking = { ...this.booking, settledOffline: status.settledOffline, prepaidCents: status.paidCents };
    void this.agenda.bookings.reload();
  }

  get state() {
    return stateOf(this.booking);
  }

  get look() {
    return STATE_LOOK[this.state];
  }

  get when(): string {
    return longDateTime(toDate(this.booking.startDateTime));
  }

  get range(): string {
    return `${hhmm(toDate(this.booking.startDateTime))} – ${hhmm(toDate(this.booking.endDateTime))}`;
  }

  /** «Pausa de 11:00 a 13:00», or null (V140). */
  get pause(): string | null {
    return pauseLabel(this.booking);
  }

  get length(): string {
    return durationText(durationMinutes(this.booking));
  }

  get amount(): string {
    // With a range (V137), «20–35 € · por poner» until the price is set.
    return this.booking.variablePrice?.pending
      ? (bookingPriceLabel(this.booking) ?? '')
      : money(this.booking.priceCents);
  }

  get prepaid(): boolean {
    return this.booking.prepaidCents > 0;
  }

  get canConfirm(): boolean {
    return canConfirm(this.booking);
  }

  get canNoShow(): boolean {
    return canMarkNoShow(this.booking);
  }

  get canCancel(): boolean {
    return canCancel(this.booking);
  }

  /** Without a Bipsy account: told by email, and nothing that needs an account applies. */
  get guest(): boolean {
    return isGuest(this.booking);
  }

  /** Booked by one account for another person: two names, and both matter. */
  get forSomeoneElse(): boolean {
    return isForSomeoneElse(this.booking);
  }

  get attendee(): string {
    return whoAttends(this.booking);
  }

  get awaitingCustomer(): boolean {
    return this.booking.status === 'AWAITING_CUSTOMER';
  }

  get deadline(): string {
    return confirmDeadlineText(this.booking);
  }

  get atHome(): boolean {
    return isAtHome(this.booking);
  }

  get where(): string | null {
    return this.booking.address ? addressLine(this.booking.address) : null;
  }

  /** On a desk «Abrir en Maps» is a plain link: no app to look for, no question to ask. */
  get mapsHref(): string {
    return this.booking.address ? mapsHref(this.booking.address) : '';
  }

  get phoneHref(): string {
    return `tel:${(this.booking.customerPhone ?? '').replace(/\s/g, '')}`;
  }

  get whatsappHref(): string {
    const phone = (this.booking.customerPhone ?? '').replace(/\D/g, '');
    return `https://wa.me/${phone.startsWith('34') ? phone : '34' + phone}`;
  }

  async confirm(): Promise<void> {
    // A variable price «on accept» asks for the price first (V137).
    if (needsPriceToConfirm(this.booking)) {
      const cents = await askFinalPrice(this.confirmService, this.booking.variablePrice!, {
        title: `Aceptar la cita de ${this.booking.customerName}`,
        confirmLabel: 'Aceptar',
      });
      if (cents === null) return;
      await this.run(() => this.agenda.confirm(this.booking.id, cents), 'Cita confirmada');
      return;
    }
    await this.run(() => this.agenda.confirm(this.booking.id), 'Cita confirmada');
  }

  async cancel(): Promise<void> {
    const answer = await this.confirmService.ask({
      title: 'Cancelar reserva',
      message: `Vas a cancelar la cita de ${this.booking.customerName}.`,
      confirmLabel: 'Cancelar la reserva',
      cancelLabel: 'Volver',
      destructive: true,
      reason: {
        label: 'Por qué cancelas',
        placeholder: 'Opcional',
        hint: 'Se lo enseñamos al cliente junto al aviso de que has cancelado.',
        maxLength: 300,
      },
    });
    if (!answer.ok) return;
    await this.run(() => this.agenda.cancel(this.booking.id, answer.reason), 'Reserva cancelada');
  }

  async noShow(): Promise<void> {
    const fee = this.auth.profile()?.cancellationFeePercent ?? 0;
    const requiresCard = this.auth.profile()?.requiresCard === true;
    const answer = await this.confirmService.ask({
      title: '¿No se presentó?',
      message:
        // A guest is exempt: there is no account to charge.
        requiresCard && fee > 0 && !this.guest
          ? `Se le cobrará la tarifa de cancelación (${fee} % del precio).`
          : 'Quedará marcada como plantón en su ficha.',
      confirmLabel: 'Sí, no vino',
      destructive: true,
    });
    if (!answer.ok) return;
    await this.run(() => this.agenda.markNoShow(this.booking.id), 'Marcada como no presentada');
  }

  async startReassign(): Promise<void> {
    this.reassigning.set(true);
    try {
      this.candidates.set(await this.agenda.availableWorkers(this.booking.id));
    } catch {
      this.candidates.set(this.team.available().map((worker) => ({ id: worker.id, name: worker.name })));
    }
  }

  async reassign(workerId: number): Promise<void> {
    await this.run(() => this.agenda.reassign(this.booking.id, workerId), 'Cita reasignada');
  }

  // ----- TIME CHANGE THE BUSINESS ASKS FOR (V135) ----------------------------
  //
  // Instead of cancelling when the problem is the time: propose another one,
  // or ask the customer to pick one. The appointment does NOT move until the
  // customer answers, and if they don't, it stays as it is — the dialog says
  // so, because that is what makes asking safe.

  /** null = closed; 'choose' = which way; then the two ways. */
  readonly changing = signal<null | 'choose' | 'NEW_TIME' | 'PICK_NEW_TIME'>(null);
  readonly changeSlots = signal<AvailabilitySlot[]>([]);
  readonly changeSlotsState = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  readonly changeSlot = signal<string | null>(null);
  changeDay = '';
  changeMessage = '';
  /** From tomorrow: the server refuses a new time less than 24 h away. */
  readonly minChangeDay = dayKey(addDays(new Date(), 1));
  readonly maxChangeDay = dayKey(addDays(new Date(), 365));

  /** Same rule as the server: alive, more than 24 h ahead, none pending. */
  get canProposeChange(): boolean {
    const b = this.booking;
    const ahead = toDate(b.startDateTime).getTime() - Date.now();
    return (b.status === 'PENDING' || b.status === 'CONFIRMED')
      && !b.changeProposal
      && ahead > CHANGE_NOTICE_MS;
  }

  /** «Le has propuesto el …» / «Le has pedido que elija otra hora». */
  get changeSummary(): string | null {
    const p = this.booking.changeProposal;
    if (!p) return null;
    return p.kind === 'NEW_TIME' && p.proposedStart
      ? `Le has propuesto el ${longDateTime(toDate(p.proposedStart))}. Esperando respuesta.`
      : 'Le has pedido que elija otra hora. Esperando respuesta.';
  }

  startChange(): void {
    this.changing.set('choose');
    this.changeMessage = '';
    this.changeDay = '';
    this.changeSlot.set(null);
    this.changeSlots.set([]);
    this.changeSlotsState.set('idle');
  }

  chooseChange(kind: 'NEW_TIME' | 'PICK_NEW_TIME'): void {
    this.changing.set(kind);
  }

  async setChangeDay(day: string): Promise<void> {
    this.changeDay = day;
    this.changeSlot.set(null);
    if (!day) return;
    this.changeSlotsState.set('loading');
    try {
      const response = await this.agenda.availability(
        this.booking.serviceId,
        new Date(`${day}T00:00:00`),
        this.booking.workerId ?? null,
        this.booking.id,
      );
      if (this.changeDay !== day) return;
      this.changeSlots.set(response.slots.filter((s) => s.available)
        .map((s) => ({ ...s, start: s.start.slice(0, 5) })));
      this.changeSlotsState.set('ready');
    } catch {
      if (this.changeDay === day) this.changeSlotsState.set('failed');
    }
  }

  async sendChange(): Promise<void> {
    const kind = this.changing();
    if (kind !== 'NEW_TIME' && kind !== 'PICK_NEW_TIME') return;
    const slot = this.changeSlot();
    if (kind === 'NEW_TIME' && (!this.changeDay || !slot)) return;
    const note = this.changeMessage.trim();
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.agenda.proposeChange(this.booking.id, {
        kind,
        ...(kind === 'NEW_TIME'
          ? { startDateTime: `${this.changeDay}T${slot}:00`, workerId: this.booking.workerId ?? null }
          : {}),
        ...(note ? { message: note } : {}),
      });
      this.toasts.show(kind === 'NEW_TIME' ? 'Propuesta enviada' : 'Petición enviada');
      this.closed.emit();
    } catch (cause) {
      // The server's reason, not a generic one: «less than 24 h», «that time
      // is taken»… are things the business can act on.
      this.toasts.error(message(cause));
    } finally {
      this.busy.set(false);
    }
  }

  async withdrawChange(): Promise<void> {
    await this.run(() => this.agenda.withdrawChange(this.booking.id), 'Cambio de hora retirado');
  }

  private async run(action: () => Promise<void>, ok: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await action();
      this.toasts.show(ok);
      this.closed.emit();
    } catch {
      this.toasts.error('No se ha podido. Inténtalo otra vez.');
    } finally {
      this.busy.set(false);
    }
  }
}

/** A time change needs more than 24 h ahead: the server's rule (V135). */
const CHANGE_NOTICE_MS = 24 * 60 * 60 * 1000;
