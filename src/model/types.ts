import type { CarrierId } from '../carriers/types';
import type { ActionRequired, Stage, TrackResponse } from '../status/types';

export type { CarrierId, ActionRequired, Stage, TrackResponse };

/** Kept as an alias for older imports. */
export type StatusStage = Stage;

/**
 * Stored data shape. The last answer from the Worker is saved as-is in the
 * optional `status` field, so adding it needed no schema version change; rows
 * saved before live status existed simply have no `status`.
 */
export type Package = {
  id: string; // uuid
  number: string; // normalized tracking number
  carrier: CarrierId;
  carrierSource: 'detected' | 'manual';
  label?: string; // the user's nickname
  addedAt: string; // ISO timestamp
  status?: TrackResponse;
};
