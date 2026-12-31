import type { AppTip } from './appContent.model';
import type { TipStyle } from './tipStyle';

// Ready-made looks and draft tips, loaded with the setup button. The words
// promise nothing the office hasn't: no prices, discounts, ratings or guarantees.

export const STARTER_TIP_THEMES: { name: string; style: TipStyle }[] = [
  { name: 'Forest Green', style: { from: '#0F4C2A', to: '#2F7A12', text: '#FFFFFF', accent: '#FFD166', pattern: 'leaves', finish: 'flat' } },
  { name: 'Ocean Blue', style: { from: '#0B3C6F', to: '#1467A8', text: '#FFFFFF', accent: '#8FE3FF', pattern: 'waves', finish: 'flat' } },
  { name: 'Sunset', style: { from: '#8A2C0D', to: '#B8480F', text: '#FFFFFF', accent: '#FFE08A', pattern: 'rays', finish: 'raised' } },
  { name: 'Royal Purple', style: { from: '#3B1A6E', to: '#6B3FA0', text: '#FFFFFF', accent: '#F7C9FF', pattern: 'dots', finish: 'glass' } },
  { name: 'Rose Salon', style: { from: '#FFE4EC', to: '#FFC9D9', text: '#5A1230', accent: '#B0174F', pattern: 'waves', finish: 'raised' } },
  { name: 'Fresh Mint', style: { from: '#E3F9EE', to: '#BDEDD6', text: '#0B4030', accent: '#0A7A55', pattern: 'leaves', finish: 'flat' } },
  { name: 'Midnight Gold', style: { from: '#14142B', to: '#2B2B52', text: '#FFF6DA', accent: '#E9B949', pattern: 'confetti', finish: 'glass' } },
  { name: 'Warm Cream', style: { from: '#FFF8E8', to: '#FFE9BF', text: '#4A3208', accent: '#9A5B00', pattern: 'dots', finish: 'raised' } },
];

type StarterTip = Pick<AppTip, 'tag' | 'title' | 'body' | 'layout' | 'imagePosition' | 'tabs'> & { theme: string; button: NonNullable<AppTip['button']> };
const plain = { layout: 'wide', imagePosition: 'right', tabs: [] as string[] } as const;

export const STARTER_TIPS: StarterTip[] = [
  { ...plain, tabs: [], theme: 'Ocean Blue', tag: 'AC care', title: 'Clean the AC filter every month', body: 'A clean filter lets the air through, so the room cools faster.', button: { text: 'See AC services', action: { type: 'search', value: 'AC' } } },
  { ...plain, tabs: [], theme: 'Fresh Mint', tag: 'Kitchen', title: 'Wipe the chimney after heavy cooking', body: 'Fresh oil comes off easily. Old oil needs a deep clean.', button: { text: 'See cleaning', action: { type: 'search', value: 'cleaning' } } },
  { ...plain, tabs: [], theme: 'Forest Green', tag: 'Washing machine', title: 'Leave the door open after a wash', body: 'The drum dries out and does not start to smell.', button: { text: 'See services', action: { type: 'search', value: 'washing machine' } } },
  { ...plain, tabs: [], theme: 'Warm Cream', tag: 'Before the visit', title: 'Keep the model number ready', body: 'It is on the sticker at the back or side, and helps us bring the right part.', button: { text: 'My bookings', action: { type: 'bookings' } } },
  { ...plain, tabs: [], theme: 'Rose Salon', tag: 'Salon at home', title: 'Set up a chair near a window', body: 'Good light and a plug point nearby are all the space we need.', button: { text: 'See salon services', action: { type: 'search', value: 'salon' } } },
  { ...plain, tabs: [], theme: 'Royal Purple', tag: 'Need help?', title: 'Talk to our team', body: 'Questions about a booking or a bill? We are happy to help.', button: { text: 'Get help', action: { type: 'support' } } },
];
