import type { Area } from './areas';
import type { HomeType } from './services';

// Short form for a city with many areas, in groups of neighbours.
// name, homes, about, visit?, near?
// Rows with their own visit advice have the most local detail and are marked
// high priority. The others get general advice (VISITS) and, without `near`,
// their neighbours in the group.
export type Row = [name: string, homes: HomeType, about: string, visit?: string, near?: string[]];

// Advice that holds anywhere, for areas without their own.
const VISITS: Record<HomeType, string[]> = {
  tower: [
    'Share your society, tower and flat number, and approve the visitor entry before the slot starts.',
    'If your building is new, check with the builder or brand whether the appliance is still under warranty.',
    'Tell us your floor and whether a service lift is available, in case a part or appliance has to be carried.',
    'A photo of the model sticker or the error code on the display helps the technician prepare.',
    'Keep the space around the appliance clear, and move anything fragile off nearby shelves.',
    'If only a tenant or a helper will be at home, share the number of the person who approves the price.',
    'Tell us how long the fault has been there and whether anyone has already tried to repair it.',
  ],
  house: [
    'Share your house number, floor and a landmark, as numbering can jump from one lane to the next.',
    'Tell us where the appliance is kept, such as the kitchen, terrace or stairs, so the technician brings the right tools.',
    'If the lane is narrow or gated, let us know where a vehicle can stop.',
    'Mention any recent power cuts or voltage changes, because they are behind many sudden faults.',
    'Keep a working power point free near the appliance, so it can be tested before and after the repair.',
    'If the floor is rented, agree with the owner on who pays before the visit.',
    'Note the brand and the approximate age of the appliance. It helps when a spare part has to be found.',
  ],
};

export const areasFrom = (groups: Row[][]): Area[] =>
  groups.flatMap((rows) =>
    rows.map(([name, homes, about, visit, near], i): Area => {
      const neighbours = [rows[i - 1], rows[i + 1], rows[i + 2] ?? rows[i - 2]].flatMap((row) => (row ? [row[0]] : []));
      return {
        name,
        homes,
        about,
        near: near ?? neighbours,
        visit: visit ?? VISITS[homes][i % VISITS[homes].length],
        ...(visit && { priority: 'high' as const }),
      };
    })
  );
