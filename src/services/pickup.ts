/**
 * Handing a bill's goods over: waiting (being made), ready (in the shop, tell the customer), done
 * (given). Bills from before this existed have no `pickup` and are left alone.
 */
export type PickupState = 'waiting' | 'ready' | 'done';

export interface IPickup {
  state: PickupState;
  /** Day promised to the customer, YYYY-MM-DD (shop day, so no time zone can move it). */
  promisedDay?: string | null;
  readyAt?: Date | null;
  doneAt?: Date | null;
  /** Last time the customer was told it is ready. */
  toldAt?: Date | null;
}

export interface PickupInput {
  state?: unknown;
  promisedDay?: unknown;
  told?: unknown;
}

const STATES: PickupState[] = ['waiting', 'ready', 'done'];

const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** The bill's pickup after a change, or why it can't be made. */
export function changePickup(
  current: IPickup | null | undefined,
  input: PickupInput,
  now: Date = new Date(),
): { pickup: IPickup } | { error: string } {
  if (input.state !== undefined && !STATES.includes(input.state as PickupState)) return { error: "Pickup must be 'waiting', 'ready' or 'done'." };
  if (input.promisedDay !== undefined && input.promisedDay !== null && !isDay(input.promisedDay)) return { error: 'The pickup day is not a valid date.' };
  if (input.state === undefined && !current) return { error: 'Say if the goods are waiting, ready or done.' };

  const state = (input.state as PickupState) ?? current!.state;
  const next: IPickup = {
    state,
    promisedDay: input.promisedDay === undefined ? current?.promisedDay ?? null : (input.promisedDay as string | null),
    readyAt: state === 'waiting' ? null : current?.readyAt ?? (state === 'ready' ? now : null),
    doneAt: state === 'done' ? current?.doneAt ?? now : null,
    toldAt: input.told === true ? now : state === 'waiting' ? null : current?.toldAt ?? null,
  };
  return { pickup: next };
}

/** Still in the shop or being made: what the pickup list shows. */
export const isPickupOpen = (p: IPickup | null | undefined): boolean => !!p && p.state !== 'done';
