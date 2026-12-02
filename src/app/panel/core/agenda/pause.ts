import { BookingResponse } from '../api/models';
import { hhmm, toDate } from '../util/dates';

/**
 * The pause of an appointment (V139): while the dye sets, the professional is
 * free for someone else. Twin of `booking_pause.dart`.
 */
export function hasPause(booking: BookingResponse): boolean {
  return !!booking.processingStart && !!booking.processingEnd;
}

/** «Pausa de 11:00 a 13:00», or null without a pause. */
export function pauseLabel(booking: BookingResponse): string | null {
  if (!booking.processingStart || !booking.processingEnd) return null;
  return `Pausa de ${hhmm(toDate(booking.processingStart))} a ${hhmm(toDate(booking.processingEnd))}`;
}
