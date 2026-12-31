import type { IStorefrontTheme } from './storefront.model';

// The looks added after the released apps were built. Those apps fall back to
// the plain classic colours for whatever a theme on one of these leaves out,
// so the server always sends the full set. The same palettes are the admin's
// presets (admin-panel lib/storefrontPresets.ts): change both together.
type Look = { header: string[]; colors: NonNullable<IStorefrontTheme['colors']> };

const NEWER_LOOKS: Record<string, Look> = {
  shivratri: {
    header: ['#10264F', '#0B1733'],
    colors: { onHeader: '#FFFFFF', accent: '#9CC9F5', onAccent: '#0B1733', surface: '#1B3566', onSurface: '#FFFFFF', tag: '#F2A33A', onTag: '#2A1600', panel: '#EEF4FC', panelBorder: '#7FA8DB', panelTitle: '#10264F', page: '#FFFFFF', pinnedBar: '#F3F7FD' },
  },
  ramnavami: {
    header: ['#B03A0A', '#7A2208'],
    colors: { onHeader: '#FFFFFF', accent: '#FFD43B', onAccent: '#4A1503', surface: '#8F2E0B', onSurface: '#FFFFFF', tag: '#2F7D32', onTag: '#FFFFFF', panel: '#FFF6E5', panelBorder: '#F59F00', panelTitle: '#7A2208', page: '#FFFFFF', pinnedBar: '#FFF9EE' },
  },
  dussehra: {
    header: ['#1F1147', '#7C2D12'],
    colors: { onHeader: '#FFFFFF', accent: '#FFB020', onAccent: '#2A0F05', surface: '#4A1D3A', onSurface: '#FFFFFF', tag: '#C92A2A', onTag: '#FFFFFF', panel: '#FFF3E8', panelBorder: '#E8590C', panelTitle: '#5A1A12', page: '#FFFFFF', pinnedBar: '#FFF7F0' },
  },
  karwachauth: {
    header: ['#2A0B3D', '#6B0F3A'],
    colors: { onHeader: '#FFFFFF', accent: '#F7C65B', onAccent: '#3A0A24', surface: '#4A0E3C', onSurface: '#FFFFFF', tag: '#D01745', onTag: '#FFFFFF', panel: '#FDF1F6', panelBorder: '#D98BA6', panelTitle: '#6B0F3A', page: '#FFFFFF', pinnedBar: '#FEF5F9' },
  },
  chhath: {
    header: ['#3B1B5A', '#B4461B'],
    colors: { onHeader: '#FFFFFF', accent: '#FFC04A', onAccent: '#3B1405', surface: '#5A2350', onSurface: '#FFFFFF', tag: '#FFC04A', onTag: '#3B1405', panel: '#FFF4EA', panelBorder: '#EE9A4D', panelTitle: '#7A2E12', page: '#FFFFFF', pinnedBar: '#FFF7F0' },
  },
  gurunanak: {
    header: ['#0C2A5B', '#123F73'],
    colors: { onHeader: '#FFFFFF', accent: '#F4B83F', onAccent: '#0C2A5B', surface: '#17477F', onSurface: '#FFFFFF', tag: '#F28C1B', onTag: '#2A1400', panel: '#EFF5FC', panelBorder: '#E0A93A', panelTitle: '#0C2A5B', page: '#FFFFFF', pinnedBar: '#F3F8FD' },
  },
};

/** A theme's own colours, with its look's filled in where older apps need them. */
export function fullColors(theme: Pick<IStorefrontTheme, 'base' | 'header' | 'colors'>): { header?: string[]; colors: IStorefrontTheme['colors'] } {
  const look = NEWER_LOOKS[theme.base];
  return { header: theme.header?.length ? theme.header : look?.header, colors: { ...look?.colors, ...theme.colors } };
}
