/**
 * Phase 15.4 timed services (opt-in, headless). A service is a single paid, timed interaction between
 * a customer and an eligible worker inside an existing logical space (15.0). Time is the logical clock
 * only. The booking is the one canonical record: it holds the worker slot, the space seat and, once
 * completed, the proof of the single charge. Nothing here owns money; payment goes through the ledger.
 *
 * Who pays whom: the customer's own account pays the establishment's building account
 * (`building.accountId`) one total price when, and only when, the booking completes. The worker is not
 * paid by the service; wages remain the existing employment contract's business.
 */
export interface ServiceDefinition {
  id: string;
  buildingId: string;
  spaceId: string;
  name: string;
  priceCents: number;
  durationMinutes: number;
  /** A booked service that has not started this many minutes after `scheduledAt` is cancelled as a no-show. */
  graceMinutes: number;
}
export type BookingStatus = 'booked' | 'active' | 'completed' | 'cancelled';
export type CancelReason = 'customer' | 'worker' | 'interrupted' | 'no-show' | 'funds';
/**
 * What starting a service did to one participant, so cancelling can undo exactly that and nothing else.
 * `startedAt`/`until` identify the activity the service wrote; if the participant has since moved on to
 * anything else it is left alone. `restoreUntil` is set when a working worker was only extended.
 */
export interface ServiceHold { kind: 'idle' | 'working'; startedAt: number; until: number; restoreUntil?: number; parked: boolean }
export interface ServiceBooking {
  id: string;
  serviceId: string;
  customerId: string;
  workerId: string;
  buildingId: string;
  spaceId: string;
  /** Frozen from the definition when booked; later definition changes never reprice a booking. */
  priceCents: number;
  durationMinutes: number;
  scheduledAt: number;
  startBy: number;
  status: BookingStatus;
  startedAt?: number;
  endsAt?: number;
  endedAt?: number;
  /** Equals `priceCents` on a completed booking and 0 on every other one: the exactly-once receipt. */
  chargedCents: number;
  reason?: CancelReason;
  /** Only while active: the participant activity/decision parking this service created. Removed when it ends. */
  held?: { customer?: ServiceHold; worker?: ServiceHold };
}
export interface ServiceStats { booked: number; started: number; completed: number; cancelled: number; chargedCents: number }
export interface ServiceState {
  version: 1;
  definitions: Record<string, ServiceDefinition>;
  bookings: Record<string, ServiceBooking>;
  stats: ServiceStats;
}
export type ServiceCommand =
  | { type: 'service.book'; serviceId: string; customerId: string; workerId: string; scheduledAt: number }
  | { type: 'service.start' | 'service.complete'; bookingId: string }
  | { type: 'service.cancel'; bookingId: string; reason: CancelReason };
