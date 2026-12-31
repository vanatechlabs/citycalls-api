import { z } from 'zod';

// The 3D look of a theme (admin → App Themes → 3D look): one live scene in the
// app header and seven effects, each with a switch and a 0–100 strength. The
// admin's lib/themeScene/graphics.ts keeps the same lists.
export const GRADING_LOOKS = ['natural', 'warm', 'cool', 'cinematic', 'vivid', 'royal'] as const;
export const PBR_MATERIALS = ['gold', 'brass', 'silver', 'copper', 'marble', 'clay'] as const;
export const THEME_SCENES = [
  'auto', 'podium', 'diyas', 'tree', 'mirrorball', 'gulal', 'dome', 'kites', 'arch', 'rakhi', 'matki', 'modak', 'lamp', 'garba',
  'midnight', 'skyline', 'cottage', 'bonfire', 'pongal', 'flypast', 'redfort', 'pichkari', 'crescent', 'thali', 'jhula', 'dhol',
  'boat', 'bow', 'kandil', 'dhunuchi', 'sieve', 'ghat', 'pavilion', 'trishul', 'dhwaja',
] as const;
export const CELEBRATIONS = ['auto', 'fireworks', 'confetti', 'tricolour', 'snow', 'petals', 'lanterns', 'sparkles', 'gulal'] as const;

const effect = z.object({ on: z.boolean(), strength: z.number().int().min(0).max(100) });

export const themeGraphicsSchema = z.object({
  enabled: z.boolean(),
  scene: z.enum(THEME_SCENES),
  // top — above the banner; stage — below the offer tiles.
  place: z.enum(['top', 'stage']),
  quality: z.enum(['auto', 'high', 'battery']),
  grading: effect.extend({ look: z.enum(GRADING_LOOKS) }),
  geometry: effect,
  pbr: effect.extend({ material: z.enum(PBR_MATERIALS) }),
  reflections: effect,
  bloom: effect,
  fog: effect,
  // Particles in the air. Optional: looks saved before it was added have none.
  celebration: effect.extend({ kind: z.enum(CELEBRATIONS) }).optional(),
});
export type ThemeGraphics = z.infer<typeof themeGraphicsSchema>;

/** The scene filmed for phones (validated by sceneClipSchema). */
export interface SceneClip { image: string; look: string; tint?: number[] }
