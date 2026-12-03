import { z } from 'zod';

// Admin → Website Section → Footer: everything in the citycalls.in footer
// (the logo and the social icons are managed elsewhere).

export const FOOTER_LIMITS = { links: 12, addresses: 4, bottomLinks: 4 } as const;

const text = (max: number) => z.string().trim().max(max).default('');

// A site path ("/about"), an in-page anchor, or a full URL.
const linkSchema = z.string().trim().max(500).refine(
  (value) => value === '' || value.startsWith('/') || value.startsWith('#') || /^https?:\/\//i.test(value),
  'Link must start with /, # or http(s)://'
);

const linkItem = z.object({
  label: z.string().trim().min(1, 'Every link needs a label').max(60),
  href: linkSchema.refine((value) => value !== '', 'Every link needs a URL'),
}).strict();

export const footerSchema = z.object({
  // Line under the logo.
  tagline: text(300),
  // "Need Help? Call Us" box.
  helpTitle: text(60),
  helpPhone: text(30),
  helpHours: text(80),
  quickLinksTitle: text(40),
  quickLinks: z.array(linkItem).max(FOOTER_LIMITS.links),
  servicesTitle: text(40),
  services: z.array(linkItem).max(FOOTER_LIMITS.links),
  // "Get In Touch".
  contactTitle: text(40),
  phone: text(30),
  email: z.string().trim().max(120).refine((value) => value === '' || z.string().email().safeParse(value).success, 'Enter a valid email').default(''),
  addresses: z.array(z.string().trim().min(1).max(200)).max(FOOTER_LIMITS.addresses),
  // "Download Our App" — an empty link hides that store badge.
  appTitle: text(40),
  playStoreUrl: linkSchema.default(''),
  appStoreUrl: linkSchema.default(''),
  // Bottom bar: "© <year> " is added in front automatically.
  copyright: text(150),
  bottomLinks: z.array(linkItem).max(FOOTER_LIMITS.bottomLinks),
}).strict();

export type FooterContent = z.infer<typeof footerSchema>;
