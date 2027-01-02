import { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from '../lib/jwt';
import { ForbiddenError } from '../lib/errors';
import { loadUserAccess } from '../lib/userAccess';

// Admin Section → Menu Access also blocks changes behind hidden menus: a user
// with a menu list can't POST/PUT/PATCH/DELETE on an API that belongs only to
// menus they weren't given. Keys are the admin sidebar's "<Section>::<Menu>";
// "<Section>::*" means any menu of that section. A request is allowed when
// the user has ANY of the listed keys. APIs not listed here (files, own
// profile, notifications, public…) are never blocked by this.
// Background / SEO / Pages Section (and earlier Blog Section) are now
// dropdowns of Website Section: lists saved before keep their old keys, lists
// saved after carry the Website Section ones, so both are accepted.
const BACKGROUND_MENUS = ['Add BG Image', 'BG List', 'Add Parallax Image', 'Parallax List'].map((m) => `Website Section::${m}`);
const SEO_MENUS = ['Add Meta', 'Meta List', 'Advanced SEO'].map((m) => `Website Section::${m}`);

const API_MENUS: { prefix: string; keys: string[] }[] = [
  { prefix: '/websites/city-calls/home-page/hero-carousel', keys: ['Website Section::Hero Carousel'] },
  { prefix: '/websites/city-calls/home-page/offers', keys: ['Website Section::Offers & Promotions'] },
  { prefix: '/websites/city-calls/home-page/features', keys: ['Website Section::Features'] },
  { prefix: '/websites/city-calls/home-page/about', keys: ['Website Section::About'] },
  { prefix: '/websites/city-calls/home-page/popular-packages', keys: ['Website Section::Popular Packages'] },
  { prefix: '/websites/city-calls/home-page/our-services', keys: ['Website Section::Our Services'] },
  { prefix: '/websites/city-calls/home-page/counters', keys: ['Website Section::Counters'] },
  { prefix: '/websites/city-calls/home-page/faq', keys: ['Website Section::FAQ'] },
  { prefix: '/websites/city-calls/home-page/key-features', keys: ['Website Section::Why Choose Us'] },
  { prefix: '/websites/city-calls/home-page/how-it-works', keys: ['Website Section::How It Works'] },
  { prefix: '/websites/city-calls/about-page/hero', keys: ['Website Section::About Hero'] },
  { prefix: '/websites/city-calls/about-page/story', keys: ['Website Section::Our Story'] },
  { prefix: '/websites/city-calls/about-page/values', keys: ['Website Section::Our Values'] },
  { prefix: '/websites/city-calls/about-page/parallax', keys: ['Website Section::Parallax Image'] },
  { prefix: '/websites/city-calls/about-page/journey', keys: ['Website Section::Our Journey'] },
  { prefix: '/websites/help-now/home-page/hero', keys: ['Website Section::Hero Slides'] },
  { prefix: '/websites/help-now/home-page/marquee', keys: ['Website Section::Marquee Strip'] },
  { prefix: '/websites/help-now/home-page/about', keys: ['Website Section::About HelpNow'] },
  { prefix: '/websites/help-now/home-page/services', keys: ['Website Section::Service Cards'] },
  { prefix: '/websites/help-now/home-page/faq', keys: ['Website Section::Help Now FAQ'] },
  { prefix: '/websites/help-now/service-heroes', keys: ['Website Section::Service Page Hero'] },
  { prefix: '/websites/help-now/home-page/popular', keys: ['Website Section::Popular Services'] },
  { prefix: '/websites/help-now/home-page/steps', keys: ['Website Section::Booking Steps'] },
  { prefix: '/websites/help-now/home-page/pricing', keys: ['Website Section::Pricing Section'] },
  { prefix: '/websites/city-calls/home-page/launch-spotlight', keys: ['Pages Section::Launch Spotlight', 'Website Section::Launch Spotlight'] },
  { prefix: '/websites/city-calls/home-page/testimonials', keys: ['Pages Section::Testimonials', 'Website Section::Testimonials'] },
  { prefix: '/websites/city-calls/all-services', keys: ['Pages Section::All Services', 'Website Section::All Services'] },
  { prefix: '/websites/city-calls/pages', keys: ['Pages Section::Add Page', 'Pages Section::Page List', 'Website Section::Add Page', 'Website Section::Page List'] },
  { prefix: '/websites/city-calls/backgrounds', keys: ['Background Section::*', ...BACKGROUND_MENUS] },
  { prefix: '/websites/city-calls/parallax', keys: ['Background Section::*', ...BACKGROUND_MENUS] },
  { prefix: '/websites/city-calls/blogs', keys: ['Blog Section::*', 'Website Section::Add Blog', 'Website Section::Blog List'] },
  { prefix: '/websites/city-calls/location-pages', keys: ['Blog Section::*', 'Website Section::Add Location Page', 'Website Section::Location Page List'] },
  { prefix: '/websites/city-calls/sub-location-pages', keys: ['Blog Section::*', 'Website Section::Add Sub Location Page', 'Website Section::Sub Location Page List'] },
  { prefix: '/websites/city-calls/city-cards', keys: ['Blog Section::*', 'Website Section::City Cards'] },
  { prefix: '/websites/city-calls/seo', keys: ['SEO Section::SEO Manager', ...SEO_MENUS] },
  { prefix: '/websites/city-calls/social-links', keys: ['SEO Section::Social Media', 'Website Section::Social Media'] },
  { prefix: '/websites/city-calls/footer', keys: ['Website Section::Footer'] },
  { prefix: '/websites/city-calls/seo-files', keys: ['SEO Section::SEO Manager', ...SEO_MENUS] },
  { prefix: '/websites/city-calls/navbar', keys: ['Admin Section::Navbar List'] },
  { prefix: '/registrations', keys: ['Service Call Section::*', 'Help Now Call Section::*'] },
  { prefix: '/call-enquiries', keys: ['Call Enquiry Section::*'] },
  { prefix: '/customer-profiles', keys: ['Customer Section::*'] },
  { prefix: '/enquiries', keys: ['Enquiry Section::*'] },
  { prefix: '/websites/help-now/quick-bookings', keys: ['Enquiry Section::*'] },
  { prefix: '/masters', keys: ['Admin Section::Masters'] },
  { prefix: '/server-assets', keys: ['Admin Section::Server Management'] },
  { prefix: '/registration-number-settings', keys: ['Admin Section::Settings'] },
  { prefix: '/websites/city-calls/site-settings', keys: ['Admin Section::Settings'] },
  { prefix: '/roles', keys: ['Admin Section::Roles & Permissions'] },
  { prefix: '/users', keys: ['Admin Section::Staff & Team Members', 'Admin Section::Roles & Permissions'] },
  { prefix: '/branches', keys: ['Organization::Branches'] },
  { prefix: '/sub-branches', keys: ['Organization::Sub-Branches'] },
  { prefix: '/teams', keys: ['Organization::Teams', 'Vendor App::Teams'] },
  { prefix: '/vendor-app', keys: ['Vendor App::*'] },
  { prefix: '/skills', keys: ['Admin Section::Masters'] },
  { prefix: '/time-slots', keys: ['Admin Section::Masters'] },
  { prefix: '/dispatch/settings', keys: ['Operations::Dispatch Board'] },
  { prefix: '/payouts', keys: ['Vendor App::Payouts', 'Finance::*'] },
  { prefix: '/app-releases', keys: ['Customer App::App Updates', 'Vendor App::App Updates'] },
  { prefix: '/campaigns', keys: ['Communications::Campaigns'] },
  { prefix: '/notification-templates', keys: ['Communications::Templates'] },
  { prefix: '/ai/settings', keys: ['Analytics & Intelligence::AI Settings'] },
  { prefix: '/import', keys: ['System & Data::Import/Export', 'Leads::Bulk Import'] },
  { prefix: '/vendors', keys: ['Workforce::Vendors', 'Vendor App::Vendors', 'Vendor App::KYC Review'] },
  { prefix: '/vendor-invoices', keys: ['Workforce::Vendors', 'Vendor App::Vendors', 'Vendor App::Payouts', 'Finance::*'] },
  { prefix: '/vendor-bank-changes', keys: ['Workforce::Vendors', 'Vendor App::Vendors', 'Vendor App::Payouts', 'Finance::*'] },
  { prefix: '/vendor-payouts', keys: ['Workforce::Vendors', 'Vendor App::Vendors', 'Vendor App::Payouts', 'Finance::*'] },
  { prefix: '/employees', keys: ['Workforce::Employees', 'Workforce::Availability', 'Vendor App::Employees', 'Vendor App::Availability'] },
  { prefix: '/services', keys: ['Catalog::Services', 'Beauty & Salon::Beauty Services'] },
  { prefix: '/happy-calls', keys: ['Quality Assurance::Happy Calls'] },
  { prefix: '/reopen-requests', keys: ['Quality Assurance::Reopen Requests', 'Operations::*'] },
  { prefix: '/complaints', keys: ['Quality Assurance::Complaints', 'Calls::*'] },
  // Shared by several screens (a call can create a lead / customer / request).
  { prefix: '/calls', keys: ['Calls::*'] },
  { prefix: '/leads', keys: ['Leads::*', 'Calls::*'] },
  { prefix: '/customers', keys: ['Customers::*', 'Beauty & Salon::Beauty Customers', 'Calls::*', 'Service Call Section::*', 'Call Enquiry Section::*', 'Operations::*'] },
  { prefix: '/service-requests', keys: ['Operations::*', 'Customer Section::*', 'Beauty & Salon::Beauty Requests', 'Calls::*', 'Quality Assurance::*'] },
  { prefix: '/estimates', keys: ['Finance::*', 'Operations::*'] },
  { prefix: '/proforma-invoices', keys: ['Finance::*', 'Operations::*'] },
  { prefix: '/invoices', keys: ['Finance::*', 'Operations::*'] },
  { prefix: '/credit-notes', keys: ['Finance::*'] },
  { prefix: '/debit-notes', keys: ['Finance::*'] },
];

// The user's own things (FCM token, availability) stay open to everyone.
const ALWAYS_OPEN = ['/employees/me', '/customers/me'];

// Field roles work only from the vendor mobile app, never the admin sidebar
// these menus describe — a menu list set on one of them (even by mistake)
// would otherwise block every job action they take (sync, payments,
// estimates). Their access is already limited by role permissions and the
// own-job checks on each route.
const FIELD_ROLES = new Set(['EMPLOYEE', 'TECHNICIAN', 'VENDOR_TECHNICIAN']);

export function isExemptFromMenuAccess(role: string): boolean {
  return role === 'SUPER_ADMIN' || FIELD_ROLES.has(role);
}
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const matches = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function menusForApiPath(path: string): string[] | null {
  if (ALWAYS_OPEN.some((p) => matches(path, p))) return null;
  // Longest prefix wins (e.g. /ai/settings before a shorter /ai rule).
  const rule = API_MENUS.filter((r) => matches(path, r.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return rule?.keys ?? null;
}

export function hasAnyMenu(allowed: string[], keys: string[]) {
  return keys.some((key) =>
    key.endsWith('::*') ? allowed.some((a) => a.startsWith(key.slice(0, -1))) : allowed.includes(key)
  );
}

export async function menuAccessGuard(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!WRITE_METHODS.has(req.method)) return next();
    const keys = menusForApiPath(req.path);
    if (!keys) return next();

    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return next(); // the route's own auth answers 401
    let userId: string;
    try {
      const payload = verifyAccessToken(header.slice('Bearer '.length));
      // A customer session (staff number in the customer app) acts as a
      // CUSTOMER — the staff Menu Access list doesn't apply to it.
      if (payload.persona === 'CUSTOMER') return next();
      userId = payload.sub;
    } catch {
      return next();
    }

    const access = await loadUserAccess(userId);
    if (!access) return next(); // the route's own auth answers 401
    if (isExemptFromMenuAccess(access.role) || !Array.isArray(access.menuAccess)) return next();
    if (hasAnyMenu(access.menuAccess, keys)) return next();
    next(new ForbiddenError("You don't have access to this menu"));
  } catch (error) {
    next(error);
  }
}
