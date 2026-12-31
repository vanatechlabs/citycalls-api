import { z } from 'zod';

// How a tip card looks. Phones always get the finished colours, never a theme's
// name, so a theme made in the CRM today works in apps installed long ago.

export const TIP_PATTERNS = ['none', 'dots', 'rays', 'waves', 'confetti', 'leaves'] as const;
export const TIP_FINISHES = ['flat', 'glass', 'raised'] as const;
export const TIP_IMAGE_POSITIONS = ['right', 'left', 'top', 'background'] as const;
export const TIP_LAYOUTS = ['wide', 'tall'] as const;
export const TIP_MODES = ['FEATURED', 'TIPS', 'BOTH'] as const;
export const TIP_ORDERS = ['FEATURED_FIRST', 'TIPS_FIRST'] as const;

const color = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A2B3C').transform((value) => value.toUpperCase());

export const tipStyleSchema = z.object({
  from: color,
  to: color,
  text: color,
  accent: color,
  pattern: z.enum(TIP_PATTERNS).default('none'),
  finish: z.enum(TIP_FINISHES).default('flat'),
}).strict();
export type TipStyle = z.infer<typeof tipStyleSchema>;

/** The look of a tip without a theme. The admin's lib/tips.ts has the same one. */
export const DEFAULT_TIP_STYLE: TipStyle = { from: '#0F4C2A', to: '#3E8914', text: '#FFFFFF', accent: '#FFD166', pattern: 'none', finish: 'flat' };
