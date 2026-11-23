// The final price of a variable-price appointment (V137), asked the same way
// when accepting one «on accept» and when collecting one «on arrival».
import { BookingResponse, VariablePriceView } from '../core/api/models';
import { ConfirmService } from '../ui/confirm.service';

/** «20–35 €», with decimals only where there are any. */
export function euroRange(minCents: number, maxCents: number): string {
  const amount = (cents: number) =>
    new Intl.NumberFormat('es-ES', {
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  return `${amount(minCents)}–${amount(maxCents)} €`;
}

/** The appointment's price as the panel shows it: «20–35 € · por poner» while unset. */
export function bookingPriceLabel(booking: Pick<BookingResponse, 'priceCents' | 'variablePrice'>): string | null {
  const range = booking.variablePrice;
  if (range?.pending) return `${euroRange(range.minCents, range.maxCents)} · por poner`;
  return booking.priceCents == null
    ? null
    : new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(booking.priceCents / 100);
}

/** It has to have its price to be accepted: a service priced «on accept». */
export function needsPriceToConfirm(booking: BookingResponse): boolean {
  return !!booking.variablePrice?.pending && booking.variablePrice.moment === 'ON_ACCEPT';
}

/**
 * Asks for the final price. Null if the dialog was closed without one.
 *
 * The same rules the server applies: inside the range frozen in the
 * appointment. The hint is the app's (`finalPriceHelp`).
 */
export async function askFinalPrice(
  confirm: ConfirmService,
  range: VariablePriceView,
  opts: { title: string; confirmLabel: string; initialCents?: number | null },
): Promise<number | null> {
  const answer = await confirm.ask({
    title: opts.title,
    message: `Entre ${euroRange(range.minCents, range.maxCents)}: es lo que vio el cliente al reservar.`,
    confirmLabel: opts.confirmLabel,
    amount: {
      label: 'Precio final',
      minCents: range.minCents,
      maxCents: range.maxCents,
      initialCents: opts.initialCents,
      hint: 'El cliente lo verá en su cita. Si hay cargo por cancelar o por no venir, se calcula sobre el mínimo.',
    },
  });
  return answer.ok && answer.amountCents != null ? answer.amountCents : null;
}

/**
 * Accepts a request, asking for its final price first when the service is
 * priced «on accept». False if the price dialog was closed: nothing was sent.
 * Errors from the server propagate, as with a plain confirm.
 */
export async function acceptBooking(
  agenda: { confirm(id: number, finalPriceCents?: number): Promise<void> },
  confirm: ConfirmService,
  booking: BookingResponse,
): Promise<boolean> {
  let finalPriceCents: number | undefined;
  if (needsPriceToConfirm(booking)) {
    const cents = await askFinalPrice(confirm, booking.variablePrice!, {
      title: `Aceptar la cita de ${booking.customerName}`,
      confirmLabel: 'Aceptar',
    });
    if (cents === null) return false;
    finalPriceCents = cents;
  }
  await agenda.confirm(booking.id, finalPriceCents);
  return true;
}
