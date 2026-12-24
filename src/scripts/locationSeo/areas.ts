import type { HomeType } from './services';

// A locality with its own sub location pages. `about`, `covers` and `visit` are
// what makes each area's pages different — add real local detail there (or in
// admin) rather than repeating the same lines.
export interface Area {
  name: string;
  // "Alpha 1, Greater Noida", when it isn't simply "<name>, <city>".
  full?: string;
  // Mostly flats in towers, or mostly independent houses and builder floors.
  homes: HomeType;
  about: string;
  // Parts of the area, or its societies, when it has well-known ones.
  covers?: string[];
  // Neighbouring areas in this list; linked to each other.
  near: string[];
  // What a visit here involves. Areas with it get the fuller local text.
  visit?: string;
  // Can be seeded first, with "--priority=high".
  priority?: 'high' | 'medium';
}
