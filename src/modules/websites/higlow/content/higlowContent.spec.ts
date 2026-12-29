// What each HiGlow website section holds. One spec drives both the backend
// validation (higlowContent.schema.ts) and Admin → Website Section → HiGlow,
// which renders its forms from these field lists (sent with every section).

export type FieldSpec = { key: string; label: string; hint?: string } & (
  | { type: 'text'; max?: number; required?: boolean; placeholder?: string }
  | { type: 'textarea'; max?: number; rows?: number; required?: boolean }
  | { type: 'number'; min?: number; max?: number }
  | { type: 'boolean' }
  | { type: 'image' }
  | { type: 'select'; options: { value: string; label: string }[] }
  // A dropdown filled from other HiGlow content (catalog / location pages).
  | { type: 'ref'; source: 'category' | 'service' | 'city'; optional?: boolean }
  | { type: 'strings'; itemLabel: string; max?: number; maxItems?: number }
  | { type: 'list'; itemLabel: string; titleKey?: string; maxItems?: number; fields: FieldSpec[] }
);

export interface SectionSpec {
  key: string;
  label: string;
  group: 'Home Page' | 'About Page' | 'Services' | 'Location Pages' | 'Pages' | 'Settings';
  description: string;
  fields: FieldSpec[];
}

const visible: FieldSpec = { key: 'visible', label: 'Show this section', type: 'boolean', hint: 'Untick to hide it from the website.' };
const eyebrow: FieldSpec = { key: 'eyebrow', label: 'Subheading', type: 'text', max: 80 };
const heading: FieldSpec = { key: 'heading', label: 'Main Heading', type: 'text', max: 140, required: true };
const highlight: FieldSpec = { key: 'highlight', label: 'Highlight Text', type: 'text', max: 80, hint: 'Part of the heading shown in the glow colour.' };
const description: FieldSpec = { key: 'description', label: 'Short Description', type: 'textarea', max: 400, rows: 2 };
const slug: FieldSpec = { key: 'slug', label: 'URL Slug', type: 'text', max: 80, required: true, hint: 'Lowercase words joined by hyphens, e.g. gold-facial.' };
const seo: FieldSpec[] = [
  { key: 'seoTitle', label: 'SEO Title', type: 'text', max: 120, hint: 'Leave empty for the automatic title.' },
  { key: 'seoDescription', label: 'SEO Description', type: 'textarea', max: 320, rows: 2, hint: 'Leave empty for the automatic description.' },
];
const active: FieldSpec = { key: 'active', label: 'Active', type: 'boolean' };
// A page's top banner: small text, a white + gold title, a line under it and the image.
const pageHero: FieldSpec[] = [
  { key: 'eyebrow', label: 'Small Text Above the Title', type: 'text', max: 60 },
  { key: 'titleWhite', label: 'Title — White Part', type: 'text', max: 60, required: true },
  { key: 'titleGold', label: 'Title — Gold Part', type: 'text', max: 60, hint: 'Shown after the white part, in gold.' },
  { key: 'subtitle', label: 'Line Under the Title', type: 'textarea', max: 200, rows: 2 },
  { key: 'image', label: 'Banner Image', type: 'image' },
];

export const HIGLOW_SECTIONS: SectionSpec[] = [
  {
    // (key "settings": the contact details also feed the contact page and floating buttons)
    key: 'settings',
    label: 'Footer',
    group: 'Settings',
    description: 'Everything in the website footer — the banner on top, text, links, contact details, app links and the copyright line. Phone, email, addresses and hours also show on the contact page and the floating buttons.',
    fields: [
      { key: 'ctaEyebrow', label: 'Banner — Small Text', type: 'text', max: 60 },
      { key: 'ctaHeading', label: 'Banner — Heading', type: 'text', max: 100, required: true },
      { key: 'ctaHighlight', label: 'Banner — Highlight', type: 'text', max: 60, hint: 'Part of the heading shown in italics.' },
      { key: 'tagline', label: 'Tagline', type: 'text', max: 120, required: true },
      { key: 'description', label: 'Text Under the Logo', type: 'textarea', max: 400, rows: 2 },
      { key: 'exploreHeading', label: 'Links Column — Heading', type: 'text', max: 40, required: true },
      {
        key: 'exploreLinks', label: 'Links Column — Links', type: 'list', itemLabel: 'Link', titleKey: 'label', maxItems: 12,
        fields: [
          { key: 'label', label: 'Label', type: 'text', max: 60, required: true },
          { key: 'href', label: 'URL / Path', type: 'text', max: 500, required: true, hint: 'Starts with /, # or https://' },
        ],
      },
      { key: 'servicesHeading', label: 'Services Column — Heading', type: 'text', max: 40, required: true },
      {
        key: 'services', label: 'Services Column — Services', type: 'list', itemLabel: 'Service', titleKey: 'service', maxItems: 12,
        fields: [{ key: 'service', label: 'Service', type: 'ref', source: 'service' }],
      },
      { key: 'contactHeading', label: 'Contact Column — Heading', type: 'text', max: 40, required: true },
      { key: 'phone', label: 'Phone (as shown)', type: 'text', max: 30, required: true, placeholder: '+91 74288 08884' },
      { key: 'whatsapp', label: 'WhatsApp Number', type: 'text', max: 15, required: true, hint: 'Digits with country code, e.g. 917428808884.' },
      { key: 'email', label: 'Email', type: 'text', max: 120, required: true },
      { key: 'addresses', label: 'Addresses', type: 'strings', itemLabel: 'Address', max: 200, maxItems: 4, hint: 'Up to 4. The first one is shown on the contact page map.' },
      { key: 'hours', label: 'Opening Hours', type: 'text', max: 80, required: true },
      { key: 'instagram', label: 'Instagram Link', type: 'text', max: 300 },
      { key: 'facebook', label: 'Facebook Link', type: 'text', max: 300 },
      { key: 'youtube', label: 'YouTube Link', type: 'text', max: 300 },
      { key: 'showApps', label: 'Show app download buttons', type: 'boolean' },
      { key: 'appHeading', label: 'Apps — Heading', type: 'text', max: 40 },
      { key: 'playStoreUrl', label: 'Google Play Link', type: 'text', max: 300 },
      { key: 'appStoreUrl', label: 'App Store Link', type: 'text', max: 300 },
      { key: 'showAreas', label: 'Show "Areas we serve" links', type: 'boolean' },
      { key: 'areasLabel', label: 'Areas — Label', type: 'text', max: 40 },
      { key: 'copyright', label: 'Copyright Line', type: 'text', max: 160, required: true, hint: '"© <year> HiGlow — " is added before it.' },
    ],
  },
  {
    key: 'seo',
    label: 'SEO & Meta Tags',
    group: 'Settings',
    description: 'Google title and description of the main pages, and the image shown when a link is shared.',
    fields: [
      { key: 'homeTitle', label: 'Home — Title', type: 'text', max: 140, required: true },
      { key: 'homeDescription', label: 'Home — Description', type: 'textarea', max: 320, rows: 2, required: true },
      { key: 'servicesTitle', label: 'Services — Title', type: 'text', max: 140, required: true },
      { key: 'servicesDescription', label: 'Services — Description', type: 'textarea', max: 320, rows: 2, required: true },
      { key: 'aboutTitle', label: 'About — Title', type: 'text', max: 140, required: true },
      { key: 'aboutDescription', label: 'About — Description', type: 'textarea', max: 320, rows: 2, required: true },
      { key: 'galleryTitle', label: 'Gallery — Title', type: 'text', max: 140, required: true },
      { key: 'galleryDescription', label: 'Gallery — Description', type: 'textarea', max: 320, rows: 2, required: true },
      { key: 'contactTitle', label: 'Contact — Title', type: 'text', max: 140, required: true },
      { key: 'contactDescription', label: 'Contact — Description', type: 'textarea', max: 320, rows: 2, required: true },
      { key: 'shareImage', label: 'Share Image (OG)', type: 'image', hint: 'Shown on WhatsApp / Facebook when a page link is shared.' },
    ],
  },
  {
    key: 'hero',
    label: 'Hero Carousel',
    group: 'Home Page',
    description: 'The full-screen slides at the top of the home page.',
    fields: [
      {
        key: 'slides', label: 'Slides', type: 'list', itemLabel: 'Slide', titleKey: 'title', maxItems: 8,
        fields: [
          { key: 'image', label: 'Background Image', type: 'image' },
          { key: 'subtitle', label: 'Small Text Above', type: 'text', max: 80 },
          { key: 'title', label: 'Title', type: 'text', max: 100, required: true },
          { key: 'description', label: 'Description', type: 'textarea', max: 300, rows: 2 },
          active,
        ],
      },
      { key: 'primaryLabel', label: 'First Button', type: 'text', max: 40, required: true },
      { key: 'secondaryLabel', label: 'Second Button', type: 'text', max: 40, required: true },
    ],
  },
  {
    key: 'quickBook',
    label: 'Quick Book',
    group: 'Home Page',
    description: 'The short "call me back" form under the hero (also on location pages). Requests go to Enquiry Section → HiGlow Quick Booking.',
    fields: [visible, eyebrow, heading, highlight, description, { key: 'buttonLabel', label: 'Button Text', type: 'text', max: 40, required: true }],
  },
  {
    key: 'offers',
    label: 'Offers & Promotions',
    group: 'Home Page',
    description: 'Offer cards on the home page. A card can open the booking form for a service.',
    fields: [
      visible, eyebrow, heading, highlight, description,
      {
        key: 'items', label: 'Offers', type: 'list', itemLabel: 'Offer', titleKey: 'title', maxItems: 12,
        fields: [
          { key: 'badge', label: 'Badge', type: 'text', max: 40, placeholder: 'New' },
          { key: 'title', label: 'Title', type: 'text', max: 100, required: true },
          { key: 'description', label: 'Description', type: 'textarea', max: 300, rows: 2 },
          { key: 'image', label: 'Image', type: 'image' },
          { key: 'service', label: 'Book Service', type: 'ref', source: 'service', optional: true, hint: 'The service the "Book" button opens.' },
          { key: 'buttonLabel', label: 'Button Text', type: 'text', max: 40 },
          active,
        ],
      },
    ],
  },
  {
    key: 'marquee',
    label: 'Marquee Strip',
    group: 'Home Page',
    description: 'The scrolling words strip.',
    fields: [
      visible,
      {
        key: 'phrases', label: 'Phrases', type: 'list', itemLabel: 'Phrase', titleKey: 'text', maxItems: 12,
        fields: [
          { key: 'text', label: 'Text', type: 'text', max: 60, required: true },
          { key: 'filled', label: 'Filled (else outlined)', type: 'boolean' },
        ],
      },
    ],
  },
  {
    key: 'features',
    label: 'Features',
    group: 'Home Page',
    description: 'The six large category cards ("Discover" opens that category on the services page).',
    fields: [
      visible, eyebrow, heading, highlight, description,
      {
        key: 'cards', label: 'Cards', type: 'list', itemLabel: 'Card', titleKey: 'title', maxItems: 9,
        fields: [
          { key: 'category', label: 'Category', type: 'ref', source: 'category' },
          { key: 'title', label: 'Title', type: 'text', max: 60, required: true },
          { key: 'blurb', label: 'Small Text', type: 'text', max: 80 },
          { key: 'image', label: 'Image', type: 'image' },
        ],
      },
    ],
  },
  {
    key: 'about',
    label: 'About',
    group: 'Home Page',
    description: 'The About block of the home page.',
    fields: [
      visible, eyebrow,
      { key: 'heading', label: 'Main Heading', type: 'text', max: 120, required: true, hint: 'The last word is shown in the glow colour.' },
      { key: 'lead', label: 'Italic Line', type: 'text', max: 200 },
      { key: 'body', label: 'Paragraph', type: 'textarea', max: 800, rows: 4 },
      { key: 'image', label: 'Image', type: 'image' },
      { key: 'years', label: 'Badge Number', type: 'number', min: 0, max: 1000 },
      { key: 'yearsLabel', label: 'Badge Text', type: 'text', max: 40 },
      { key: 'points', label: 'Points', type: 'strings', itemLabel: 'Point', max: 60, maxItems: 8 },
    ],
  },
  {
    key: 'priceList',
    label: 'Our Services (Price List)',
    group: 'Home Page',
    description: 'Heading of the price list. The services and prices themselves are under Services & Prices.',
    fields: [eyebrow, heading, highlight, { key: 'subtitle', label: 'Line Under Heading', type: 'text', max: 160 }],
  },
  {
    key: 'packages',
    label: 'Popular Packages',
    group: 'Home Page',
    description: 'Package cards and the Salon at Home banner.',
    fields: [
      visible, eyebrow, heading, highlight, description,
      {
        key: 'cards', label: 'Package Cards', type: 'list', itemLabel: 'Package', titleKey: 'service', maxItems: 6,
        fields: [
          { key: 'service', label: 'Package / Service', type: 'ref', source: 'service' },
          { key: 'perks', label: 'What it includes', type: 'strings', itemLabel: 'Item', max: 80, maxItems: 8 },
          { key: 'featured', label: 'Highlight as "Most loved"', type: 'boolean' },
        ],
      },
      { key: 'homeTitle', label: 'Salon at Home — Title', type: 'text', max: 100 },
      { key: 'homeText', label: 'Salon at Home — Text', type: 'textarea', max: 400, rows: 2 },
      { key: 'homeImage', label: 'Salon at Home — Image', type: 'image' },
    ],
  },
  {
    key: 'howItWorks',
    label: 'How It Works',
    group: 'Home Page',
    description: 'The booking steps.',
    fields: [
      visible, eyebrow, heading, highlight,
      {
        key: 'steps', label: 'Steps', type: 'list', itemLabel: 'Step', titleKey: 'title', maxItems: 6,
        fields: [
          { key: 'title', label: 'Title', type: 'text', max: 60, required: true },
          { key: 'text', label: 'Text', type: 'textarea', max: 200, rows: 2 },
        ],
      },
      { key: 'buttonLabel', label: 'Button Text', type: 'text', max: 40, required: true },
    ],
  },
  {
    key: 'whyChooseUs',
    label: 'Why Choose Us',
    group: 'Home Page',
    description: 'Reasons to choose HiGlow, with images.',
    fields: [
      visible, eyebrow, heading, description,
      {
        key: 'items', label: 'Reasons', type: 'list', itemLabel: 'Reason', titleKey: 'title', maxItems: 6,
        fields: [
          { key: 'title', label: 'Title', type: 'text', max: 60, required: true },
          { key: 'text', label: 'Text', type: 'textarea', max: 200, rows: 2 },
          { key: 'image', label: 'Image', type: 'image' },
        ],
      },
      { key: 'quote', label: 'Quote', type: 'text', max: 120 },
      { key: 'ambienceTitle', label: 'Banner Title', type: 'text', max: 60 },
      { key: 'ambienceText', label: 'Banner Text', type: 'textarea', max: 300, rows: 2 },
    ],
  },
  {
    key: 'stats',
    label: 'Counters',
    group: 'Home Page',
    description: 'The animated numbers.',
    fields: [
      visible,
      {
        key: 'items', label: 'Counters', type: 'list', itemLabel: 'Counter', titleKey: 'label', maxItems: 6,
        fields: [
          { key: 'value', label: 'Number', type: 'number', min: 0, max: 100000000 },
          { key: 'suffix', label: 'After Number', type: 'text', max: 4, placeholder: '+' },
          { key: 'label', label: 'Label', type: 'text', max: 40, required: true },
        ],
      },
    ],
  },
  {
    key: 'testimonials',
    label: 'Testimonials',
    group: 'Home Page',
    description: 'Customer reviews.',
    fields: [
      visible, eyebrow, heading,
      {
        key: 'items', label: 'Reviews', type: 'list', itemLabel: 'Review', titleKey: 'name', maxItems: 20,
        fields: [
          { key: 'name', label: 'Name', type: 'text', max: 60, required: true },
          { key: 'role', label: 'Who', type: 'text', max: 60 },
          { key: 'quote', label: 'Review', type: 'textarea', max: 400, rows: 3, required: true },
          { key: 'rating', label: 'Stars', type: 'number', min: 1, max: 5 },
          { key: 'featured', label: 'Featured', type: 'boolean' },
        ],
      },
    ],
  },
  {
    key: 'faq',
    label: 'FAQ',
    group: 'Home Page',
    description: 'Questions and answers on the home and services pages.',
    fields: [
      visible, eyebrow, heading, highlight,
      {
        key: 'items', label: 'Questions', type: 'list', itemLabel: 'Question', titleKey: 'q', maxItems: 30,
        fields: [
          { key: 'q', label: 'Question', type: 'text', max: 200, required: true },
          { key: 'a', label: 'Answer', type: 'textarea', max: 800, rows: 3, required: true },
        ],
      },
    ],
  },
  {
    key: 'cta',
    label: 'Parallax Banner',
    group: 'Home Page',
    description: 'The full-width image banner with a button.',
    fields: [
      visible,
      { key: 'eyebrow', label: 'Small Text', type: 'text', max: 100 },
      { key: 'heading', label: 'Heading', type: 'text', max: 100, required: true },
      { key: 'buttonLabel', label: 'Button Text', type: 'text', max: 40, required: true },
      { key: 'buttonLink', label: 'Button Link', type: 'text', max: 200, required: true },
      { key: 'image', label: 'Background Image', type: 'image' },
    ],
  },
  {
    key: 'gallery',
    label: 'Gallery',
    group: 'Pages',
    description: 'Gallery page photos (the home page shows the first ones).',
    fields: [
      eyebrow, heading,
      {
        key: 'items', label: 'Photos', type: 'list', itemLabel: 'Photo', titleKey: 'title', maxItems: 80,
        fields: [
          { key: 'image', label: 'Photo', type: 'image' },
          { key: 'title', label: 'Title', type: 'text', max: 80, required: true },
          {
            key: 'category', label: 'Category', type: 'select',
            options: ['hair', 'bridal', 'makeup', 'nails', 'facial', 'salon'].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) })),
          },
        ],
      },
    ],
  },
  {
    key: 'aboutHero',
    label: 'About Hero',
    group: 'About Page',
    description: 'The banner at the top of the About page — image, small text, title and the line under it.',
    fields: pageHero,
  },
  {
    key: 'aboutStory',
    label: 'Our Story',
    group: 'About Page',
    description: 'The photo with the "10+ Years" badge, the "Our Story" heading, its lines and the button beside it.',
    fields: [
      visible,
      { key: 'image', label: 'Photo', type: 'image' },
      { key: 'imageAlt', label: 'Photo Description (alt text)', type: 'text', max: 120 },
      { key: 'statNumber', label: 'Badge Number', type: 'text', max: 10, placeholder: '10+' },
      { key: 'statLabel', label: 'Badge Text', type: 'text', max: 40, placeholder: 'Years of Artistry' },
      eyebrow,
      { key: 'headingLine1', label: 'Heading — First Line', type: 'text', max: 60, required: true },
      { key: 'headingLine2', label: 'Heading — Second Line', type: 'text', max: 60 },
      { key: 'highlight', label: 'Highlight Text', type: 'text', max: 40, hint: 'Part of the second line shown in gold italics.' },
      { key: 'lead', label: 'Quote Line', type: 'text', max: 140 },
      { key: 'paragraphs', label: 'Paragraphs', type: 'strings', itemLabel: 'Paragraph', max: 700, maxItems: 4 },
      { key: 'buttonLabel', label: 'Button Text', type: 'text', max: 40 },
      { key: 'buttonLink', label: 'Button Link', type: 'text', max: 200, placeholder: '/services' },
    ],
  },
  {
    key: 'aboutMission',
    label: 'Mission & Vision',
    group: 'About Page',
    description: 'The "What Drives Us" cards — each with its photo, label, title and text.',
    fields: [
      visible, eyebrow,
      {
        key: 'cards', label: 'Cards', type: 'list', itemLabel: 'Card', titleKey: 'tag', maxItems: 4,
        fields: [
          { key: 'tag', label: 'Label', type: 'text', max: 40, required: true },
          { key: 'titleLine1', label: 'Title — First Line', type: 'text', max: 40, required: true },
          { key: 'titleGold', label: 'Title — Gold Line', type: 'text', max: 40 },
          { key: 'text', label: 'Text', type: 'textarea', max: 300, rows: 3 },
          { key: 'image', label: 'Background Photo (on hover)', type: 'image' },
          { key: 'letter', label: 'Big Faded Letter', type: 'text', max: 2 },
          {
            key: 'icon', label: 'Icon', type: 'select',
            options: [
              { value: 'shield', label: 'Shield' }, { value: 'target', label: 'Target' }, { value: 'heart', label: 'Heart' },
              { value: 'sparkles', label: 'Sparkles' }, { value: 'star', label: 'Star' }, { value: 'eye', label: 'Eye' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'aboutValues',
    label: 'Our Values',
    group: 'About Page',
    description: 'The "Crafted With Intention" brand values.',
    fields: [
      visible, eyebrow, heading, highlight,
      { key: 'subtitle', label: 'Line Under the Heading', type: 'text', max: 120 },
      {
        key: 'values', label: 'Values', type: 'list', itemLabel: 'Value', titleKey: 'title', maxItems: 8,
        fields: [
          { key: 'title', label: 'Title', type: 'text', max: 40, required: true },
          { key: 'text', label: 'Text', type: 'textarea', max: 200, rows: 2 },
        ],
      },
    ],
  },
  {
    key: 'aboutJourney',
    label: 'Our Journey',
    group: 'About Page',
    description: 'The year-by-year timeline, each milestone with its photo.',
    fields: [
      visible, eyebrow, heading, highlight,
      { key: 'subtitle', label: 'Line Under the Heading', type: 'text', max: 120 },
      {
        key: 'timeline', label: 'Milestones', type: 'list', itemLabel: 'Milestone', titleKey: 'year', maxItems: 12,
        fields: [
          { key: 'year', label: 'Year', type: 'text', max: 10, required: true },
          { key: 'title', label: 'Title', type: 'text', max: 80, required: true },
          { key: 'text', label: 'Text', type: 'textarea', max: 200, rows: 2 },
          { key: 'image', label: 'Photo', type: 'image' },
        ],
      },
    ],
  },
  {
    key: 'aboutTeam',
    label: 'Our Team',
    group: 'About Page',
    description: 'The "Artists Behind The Magic" team cards.',
    fields: [
      visible, eyebrow, heading, highlight,
      { key: 'subtitle', label: 'Line Under the Heading', type: 'text', max: 120 },
      {
        key: 'team', label: 'Team Members', type: 'list', itemLabel: 'Member', titleKey: 'name', maxItems: 16,
        fields: [
          { key: 'name', label: 'Name', type: 'text', max: 60, required: true },
          { key: 'role', label: 'Role', type: 'text', max: 80 },
          { key: 'experience', label: 'Experience', type: 'text', max: 20 },
          { key: 'image', label: 'Photo', type: 'image' },
        ],
      },
    ],
  },
  {
    key: 'servicesHero',
    label: 'Services Page Banner',
    group: 'Pages',
    description: 'The banner at the top of the Services & Prices page.',
    fields: pageHero,
  },
  {
    key: 'galleryHero',
    label: 'Gallery Page Banner',
    group: 'Pages',
    description: 'The banner at the top of the Gallery page.',
    fields: pageHero,
  },
  {
    key: 'contactHero',
    label: 'Contact Page Banner',
    group: 'Pages',
    description: 'The banner at the top of the Contact page.',
    fields: pageHero,
  },
  {
    key: 'blogsHero',
    label: 'Blogs Page Banner',
    group: 'Pages',
    description: 'The heading at the top of the Blogs page.',
    fields: [
      eyebrow,
      { key: 'titleWhite', label: 'Title — White Part', type: 'text', max: 60, required: true },
      { key: 'titleGold', label: 'Title — Gold Part', type: 'text', max: 60 },
      { key: 'ghostWord', label: 'Big Faded Word Behind', type: 'text', max: 20 },
      { key: 'subtitle', label: 'Line Under the Title', type: 'textarea', max: 240, rows: 2 },
    ],
  },
  {
    key: 'catalog',
    label: 'Services & Prices',
    group: 'Services',
    description: 'Every service with its price — the website menu, each service page and the amount customers pay when booking.',
    fields: [
      {
        key: 'categories', label: 'Categories', type: 'list', itemLabel: 'Category', titleKey: 'title', maxItems: 30,
        fields: [
          slug,
          { key: 'title', label: 'Category Name', type: 'text', max: 80, required: true },
          { key: 'tagline', label: 'Tagline', type: 'text', max: 80 },
          { key: 'description', label: 'Description', type: 'textarea', max: 400, rows: 2 },
          { key: 'image', label: 'Image', type: 'image' },
          { key: 'benefits', label: 'Why HiGlow (points)', type: 'strings', itemLabel: 'Point', max: 80, maxItems: 8 },
          { key: 'includes', label: "What's included", type: 'strings', itemLabel: 'Item', max: 100, maxItems: 8 },
          {
            key: 'services', label: 'Services', type: 'list', itemLabel: 'Service', titleKey: 'name', maxItems: 60,
            fields: [
              slug,
              { key: 'name', label: 'Service Name', type: 'text', max: 100, required: true },
              { key: 'price', label: 'Price (₹)', type: 'number', min: 1, max: 500000 },
              { key: 'duration', label: 'Duration (minutes)', type: 'number', min: 5, max: 1440 },
              { key: 'description', label: 'Description', type: 'textarea', max: 300, rows: 2 },
              { key: 'popular', label: 'Popular', type: 'boolean' },
              { key: 'atHome', label: 'Home visit only', type: 'boolean' },
              active,
            ],
          },
          active,
        ],
      },
    ],
  },
  {
    key: 'locations',
    label: 'Location Pages',
    group: 'Location Pages',
    description: 'City pages (/salon-in-<city>) and the "Areas we serve" heading. Areas of a city are under Sub Location Pages.',
    fields: [
      eyebrow, heading, highlight, description,
      {
        key: 'cities', label: 'Cities', type: 'list', itemLabel: 'City', titleKey: 'name', maxItems: 30,
        fields: [
          { ...slug, hint: 'The page is /salon-in-<slug>, e.g. ghaziabad.' },
          { key: 'name', label: 'City Name', type: 'text', max: 60, required: true },
          { key: 'salon', label: 'Our salon is in this city', type: 'boolean' },
          { key: 'intro1', label: 'Intro (first paragraph)', type: 'textarea', max: 600, rows: 3, required: true },
          { key: 'intro2', label: 'Intro (second paragraph)', type: 'textarea', max: 600, rows: 3 },
          { key: 'highlights', label: 'Highlights', type: 'strings', itemLabel: 'Highlight', max: 60, maxItems: 6 },
          { key: 'image', label: 'Banner Image', type: 'image' },
          ...seo,
          active,
        ],
      },
    ],
  },
  {
    key: 'subLocations',
    label: 'Sub Location Pages',
    group: 'Location Pages',
    description: 'Area pages inside a city (/salon-in-<city>/<area>).',
    fields: [
      {
        key: 'areas', label: 'Areas', type: 'list', itemLabel: 'Area', titleKey: 'name', maxItems: 200,
        fields: [
          { key: 'city', label: 'City', type: 'ref', source: 'city' },
          { ...slug, hint: 'The page is /salon-in-<city>/<slug>, e.g. indirapuram.' },
          { key: 'name', label: 'Area Name', type: 'text', max: 60, required: true },
          { key: 'blurb', label: 'About this area (one line)', type: 'textarea', max: 300, rows: 2, required: true },
          { key: 'landmarks', label: 'Landmarks / Sectors', type: 'strings', itemLabel: 'Landmark', max: 60, maxItems: 6 },
          { key: 'nearSalon', label: 'Close to our salon', type: 'boolean' },
          ...seo,
          active,
        ],
      },
    ],
  },
];

export const HIGLOW_SECTION_KEYS = HIGLOW_SECTIONS.map((s) => s.key);
export const sectionSpec = (key: string) => HIGLOW_SECTIONS.find((s) => s.key === key);
