import type { JobDto } from './api/types';

/** The four switches fixed at creation (normalization is separate: it stays editable). */
export interface JobSwitchSet {
  skuResolution: boolean;
  locationSwitching: boolean;
  duplicateWarning: boolean;
  quantityInput: boolean;
}

export type PresetId = 'receiving' | 'warehouse' | 'capture';

/** Console-only convenience: the server stores just the switches, never a preset. */
export const PRESETS: Record<PresetId, JobSwitchSet> = {
  receiving: { skuResolution: true, locationSwitching: false, duplicateWarning: false, quantityInput: true },
  warehouse: { skuResolution: true, locationSwitching: true, duplicateWarning: false, quantityInput: true },
  capture: { skuResolution: false, locationSwitching: false, duplicateWarning: true, quantityInput: false },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export function matchPreset(s: JobSwitchSet | JobDto): PresetId | null {
  return (
    PRESET_IDS.find((id) => {
      const p = PRESETS[id];
      return (
        p.skuResolution === s.skuResolution &&
        p.locationSwitching === s.locationSwitching &&
        p.duplicateWarning === s.duplicateWarning &&
        p.quantityInput === s.quantityInput
      );
    }) ?? null
  );
}
