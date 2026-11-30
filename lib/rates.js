'use strict';

// ---------------------------------------------------------------------------
// Davilla Express — zones, rates and the status pipeline.
// Rates live here and ONLY here, so prices are easy to change in one place.
// All prices are in XOF (West African CFA franc).
// ---------------------------------------------------------------------------

const ZONES = {
  local:         { key: 'local',         label: 'Local — inside Lomé',        base: 1000,  perKg: 200,  rank: 0, blurb: 'Pickup and delivery inside Lomé.' },
  national:      { key: 'national',      label: 'National — Togo',            base: 2500,  perKg: 500,  rank: 1, blurb: 'Lomé to any town in Togo, and back.' },
  regional:      { key: 'regional',      label: 'Regional — WAEMU neighbours', base: 7500,  perKg: 1500, rank: 2, blurb: 'Benin, Burkina Faso, Côte d’Ivoire, Mali, Niger, Senegal, Guinea-Bissau.' },
  international: { key: 'international', label: 'International — rest of world', base: 25000, perKg: 5000, rank: 3, blurb: 'Beyond the region, by partner carriers.' },
};

const SERVICES = {
  express:  { key: 'express',  label: 'Express',  blurb: 'Fastest road. Same-day in Lomé, next-day national.' },
  standard: { key: 'standard', label: 'Standard', blurb: 'The everyday service. 1–3 days national.' },
  freight:  { key: 'freight',  label: 'Freight',  blurb: 'Heavy and bulky goods, moved by truck on schedule.' },
};

// The delivery pipeline, in order. A shipment only ever moves forward.
const PIPELINE = ['Booked', 'Picked Up', 'In Transit', 'Arrived at Hub', 'Out for Delivery', 'Delivered'];
// Side states a shipment can be moved into from any non-terminal state.
const SIDE_STATES = ['Exception', 'Cancelled'];
const TERMINAL = ['Delivered', 'Cancelled'];
const STATUSES = [...PIPELINE, ...SIDE_STATES];

function zoneOrThrow(key) {
  const z = ZONES[key];
  if (!z) throw new Error(`Unknown zone: ${key}`);
  return z;
}

// The route is priced on the farther of the two zones: a parcel from Lomé to
// another WAEMU country crosses the regional road, whichever end you start at.
function effectiveZone(fromKey, toKey) {
  const a = zoneOrThrow(fromKey);
  const b = zoneOrThrow(toKey);
  return a.rank >= b.rank ? a : b;
}

// Quote = base + perKg × weight, rounded to the nearest 50 XOF.
function quote(fromKey, toKey, weightKg) {
  const w = Number(weightKg);
  if (!Number.isFinite(w) || w <= 0) throw new Error('Weight must be a positive number of kg.');
  const z = effectiveZone(fromKey, toKey);
  const raw = z.base + z.perKg * w;
  return Math.round(raw / 50) * 50;
}

// Can a shipment in `current` move to `next`?
// Forward-only along the pipeline; Exception/Cancelled allowed from any
// non-terminal state; nothing leaves a terminal state.
function canAdvance(current, next) {
  if (!STATUSES.includes(next)) return false;
  if (TERMINAL.includes(current)) return false;
  if (current === next) return false;
  if (SIDE_STATES.includes(next)) return true;
  if (current === 'Exception') return false; // an exception must be resolved by staff judgement: only Cancelled or the next pipeline step
  const ci = PIPELINE.indexOf(current);
  const ni = PIPELINE.indexOf(next);
  if (ci === -1) return ni === 0;
  return ni === ci + 1;
}

// From an Exception, staff may resume the parcel at the next pipeline step
// after its last completed one, or cancel it. `lastPipelineStatus` handles that.
function canAdvanceFrom(current, next, lastPipelineStatus) {
  if (current !== 'Exception') return canAdvance(current, next);
  if (TERMINAL.includes(next)) return next === 'Cancelled';
  if (next === 'Cancelled') return true;
  const li = PIPELINE.indexOf(lastPipelineStatus);
  return PIPELINE.indexOf(next) === li + 1;
}

module.exports = { ZONES, SERVICES, PIPELINE, SIDE_STATES, TERMINAL, STATUSES, effectiveZone, quote, canAdvance, canAdvanceFrom };
