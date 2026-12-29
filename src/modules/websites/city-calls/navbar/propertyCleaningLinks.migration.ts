import mongoose from 'mongoose';
import { SeoMetaModel } from '../seo/seoMeta.model';
import { NavbarMenuModel } from './navbarMenu.model';
import { NavbarServiceModel } from './navbarService.model';

// Commercial, Restaurant and Villa Cleaning pages on the website: their links
// go in the Home Cleaning menu after Bathroom Cleaning, with an SEO Manager
// entry each. The menu drives the website navbar, where bookings land in admin
// (Service Call Section → Home Cleaning), Add New Call, SEO Manager and
// Background Section.
// Runs once, so a link or SEO entry deleted later in admin stays deleted.
const MIGRATION_ID = 'navbar-property-cleaning-links';
const AFTER_PATH = '/services/bathroom-cleaning';
const SITE = 'https://citycalls.in';

const unsplash = (id: string, size: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&${size}&q=70`;

interface PropertyCleaningPage {
  name: string;
  path: string;
  photo: string;
  metaTitle: string;
  metaKeywords: string;
  metaDescription: string;
  serviceName: string;
  serviceDescription: string;
}

export const PROPERTY_CLEANING_PAGES: PropertyCleaningPage[] = [
  {
    name: 'Commercial Cleaning',
    path: '/services/commercial-cleaning',
    photo: 'photo-1497366216548-37526070297c',
    metaTitle: 'Commercial Cleaning in Delhi NCR | Office Cleaning | CityCalls',
    metaKeywords:
      'commercial cleaning Delhi NCR, office cleaning services, office deep cleaning Ghaziabad, office cleaning Noida, shop cleaning service, showroom cleaning, clinic cleaning, commercial deep cleaning near me, after-hours office cleaning, post-renovation office cleaning, CityCalls',
    metaDescription:
      'Office, shop and showroom deep cleaning in Delhi NCR. Trained crew, machine floor scrubbing, washroom & pantry sanitisation, after-hours slots, GST invoice.',
    serviceName: 'Commercial & Office Cleaning Services in Delhi NCR',
    serviceDescription:
      'Deep cleaning of offices, shops, showrooms and clinics in Delhi NCR by a trained, background-verified crew: workstations, cabins, pantry, washrooms, glass and machine-scrubbed floors, before opening or after closing hours.',
  },
  {
    name: 'Restaurant Cleaning',
    path: '/services/restaurant-cleaning',
    photo: 'photo-1517248135467-4c7edcad34c4',
    metaTitle: 'Restaurant Cleaning in Delhi NCR | Kitchen Degreasing | CityCalls',
    metaKeywords:
      'restaurant cleaning Delhi NCR, restaurant kitchen cleaning, commercial kitchen deep cleaning, exhaust hood cleaning, kitchen degreasing service, cafe cleaning Ghaziabad, cloud kitchen cleaning Noida, hotel kitchen cleaning, restaurant deep cleaning near me, CityCalls',
    metaDescription:
      'Restaurant & cafe deep cleaning in Delhi NCR: kitchen degreasing, exhaust hoods, floors, drains and dining areas with food-safe products. Night shifts available.',
    serviceName: 'Restaurant & Commercial Kitchen Cleaning in Delhi NCR',
    serviceDescription:
      'Restaurant, cafe and cloud-kitchen deep cleaning in Delhi NCR: heavy kitchen grease, exhaust hoods and filters, cooking ranges, floors and drains degreased, and dining areas and washrooms sanitised with food-safe products, usually overnight.',
  },
  {
    name: 'Villa Cleaning',
    path: '/services/villa-cleaning',
    photo: 'photo-1613490493576-7fde63acd811',
    metaTitle: 'Villa Deep Cleaning in Delhi NCR | Bungalow & Farmhouse | CityCalls',
    metaKeywords:
      'villa cleaning Delhi NCR, villa deep cleaning, bungalow cleaning service, farmhouse cleaning, independent house cleaning Ghaziabad, villa cleaning Noida, villa move-in cleaning, post-renovation villa cleaning, marble floor cleaning, CityCalls',
    metaDescription:
      'Villa, bungalow and farmhouse deep cleaning in Delhi NCR. A bigger crew cleans every floor, staircase and terrace with marble-safe products. Book today.',
    serviceName: 'Villa, Bungalow & Farmhouse Deep Cleaning in Delhi NCR',
    serviceDescription:
      'Top-to-bottom deep cleaning of villas, bungalows, independent houses and farmhouses in Delhi NCR by a larger crew: every room, staircase, kitchen, bathroom, balcony and terrace, with marble- and wood-safe products and a final walkthrough.',
  },
];

// Same layout as the other service pages' entries in SEO Manager.
function openGraphTags(page: PropertyCleaningPage) {
  const image = unsplash(page.photo, 'w=1200&h=630');
  return [
    `<meta property="og:title" content="${page.metaTitle}" />`,
    `<meta property="og:description" content="${page.metaDescription}" />`,
    `<meta property="og:url" content="${SITE}${page.path}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="CityCalls" />',
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:alt" content="${page.name} in Delhi NCR - CityCalls" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${page.metaTitle}" />`,
    `<meta name="twitter:description" content="${page.metaDescription}" />`,
    `<meta name="twitter:image" content="${image}" />`,
  ].join('\n');
}

function schemaMarkup(page: PropertyCleaningPage) {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: page.serviceName,
    serviceType: page.name,
    description: page.serviceDescription,
    url: `${SITE}${page.path}`,
    image: unsplash(page.photo, 'w=1200&h=630'),
    provider: {
      '@type': 'LocalBusiness',
      name: 'CityCalls',
      url: SITE,
      telephone: '+917428808884',
      email: 'hello@citycalls.in',
      address: {
        '@type': 'PostalAddress',
        streetAddress: 'Raj Nagar',
        addressLocality: 'Ghaziabad',
        addressRegion: 'Uttar Pradesh',
        postalCode: '201002',
        addressCountry: 'IN',
      },
    },
    areaServed: ['Delhi', 'Noida', 'Ghaziabad', 'Gurugram', 'Faridabad'].map((name) => ({ '@type': 'City', name })),
  };
  return JSON.stringify(schema, null, 2);
}

export function propertyCleaningSeo(page: PropertyCleaningPage) {
  return {
    pagePath: page.path,
    metaTitle: page.metaTitle,
    metaKeywords: page.metaKeywords,
    metaDescription: page.metaDescription,
    openGraphTags: openGraphTags(page),
    schemaMarkup: schemaMarkup(page),
    canonicalUrl: `${SITE}${page.path}`,
    status: 'ACTIVE' as const,
  };
}

export async function addPropertyCleaningLinks() {
  const home = await NavbarMenuModel.findOne({ slug: 'home-cleaning' }).select('_id name').lean();
  if (!home) return;
  const first = await mongoose.connection.db!
    .collection<{ _id: string; appliedAt: Date }>('appMigrations')
    .updateOne({ _id: MIGRATION_ID }, { $setOnInsert: { appliedAt: new Date() } }, { upsert: true });
  if (first.upsertedCount !== 1) return;

  // SEO Manager entries, where the page has none yet.
  for (const page of PROPERTY_CLEANING_PAGES) {
    await SeoMetaModel.updateOne({ pagePath: page.path }, { $setOnInsert: propertyCleaningSeo(page) }, { upsert: true });
  }

  const existing = await NavbarServiceModel.find({ menuId: home._id }).sort({ sortOrder: 1, createdAt: 1 }).select('path').lean();
  const missing = PROPERTY_CLEANING_PAGES.filter((page) => !existing.some((s) => s.path.toLowerCase() === page.path)).map((page) => ({
    name: page.name,
    path: page.path,
    image: unsplash(page.photo, 'w=200&h=200'),
  }));
  if (!missing.length) return;

  // Slot them in after Bathroom Cleaning (or at the end) and renumber the rest.
  const after = existing.findIndex((s) => s.path.toLowerCase() === AFTER_PATH);
  const at = after === -1 ? existing.length : after + 1;
  const order: ((typeof existing)[number] | (typeof missing)[number])[] = [...existing.slice(0, at), ...missing, ...existing.slice(at)];
  for (const [sortOrder, item] of order.entries()) {
    if ('_id' in item) await NavbarServiceModel.updateOne({ _id: item._id }, { $set: { sortOrder } });
    else await NavbarServiceModel.create({ ...item, menuId: home._id, sortOrder, status: 'ACTIVE' });
  }
  console.log(`[navbar] added ${missing.map((l) => l.name).join(', ')} to "${home.name}"`);
}
