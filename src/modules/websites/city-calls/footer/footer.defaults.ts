import type { FooterContent } from './footer.validation';

// What the citycalls.in footer showed when it was hard-coded, so the admin
// page opens filled in and the website looks the same until it's changed.
export const FOOTER_DEFAULTS: FooterContent = {
  tagline: 'Trusted home services in Ghaziabad — verified technicians, transparent pricing, doorstep convenience.',
  helpTitle: 'Need Help? Call Us',
  helpPhone: '+91 74288 08884',
  helpHours: 'Mon - Sun: 8:00 AM - 8:00 PM',
  quickLinksTitle: 'Quick Links',
  quickLinks: [
    { label: 'Home', href: '/' },
    { label: 'About Us', href: '/about' },
    { label: 'Blogs', href: '/blogs' },
    { label: 'Contact Us', href: '/contact' },
    { label: 'Terms & Conditions', href: '/terms' },
    { label: 'Privacy Policy', href: '/privacy' },
  ],
  servicesTitle: 'Popular Services',
  services: [
    { label: 'Refrigerator Service', href: '/services/refrigerator-service' },
    { label: 'AC Service', href: '/services/ac-service' },
    { label: 'Washing Machine Services', href: '/services/washing-machine-services' },
    { label: 'Television Repair Services', href: '/services/television-repair-services' },
    { label: 'Microwave & Oven Services', href: '/services/microwave-oven-services' },
    { label: 'Geyser Repair Services', href: '/services/geyser-repair-services' },
    { label: 'Chimney Repair Services', href: '/services/chimney-repair-services' },
    { label: 'General Pest Control', href: '/services/general-pest-control' },
  ],
  contactTitle: 'Get In Touch',
  phone: '+91 74288 08884',
  email: 'support@citycalls.in',
  addresses: [
    'First Floor, A 24, A Block, Sector 63, Noida, Uttar Pradesh 201301',
    'Sector 10, Raj Nagar, Ghaziabad, Uttar Pradesh 201002',
  ],
  appTitle: 'Download Our App',
  playStoreUrl: '#',
  appStoreUrl: '#',
  copyright: 'Citytimes India Co. All rights reserved.',
  bottomLinks: [
    { label: 'Privacy Policy', href: '/privacy' },
    { label: 'Terms & Conditions', href: '/terms' },
  ],
};

// A fresh copy, so callers can never change the defaults.
export const footerDefault = (): FooterContent => structuredClone(FOOTER_DEFAULTS);
