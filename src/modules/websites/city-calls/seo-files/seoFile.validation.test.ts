import { footerSchema } from '../footer/footer.validation';
import { FOOTER_DEFAULTS } from '../footer/footer.defaults';
import { saveSeoFileSchema, seoFileNameSchema } from './seoFile.validation';

describe('SEO files', () => {
  it('accepts llms.txt, verification html and xml files', () => {
    expect(seoFileNameSchema.parse('llms.txt')).toBe('llms.txt');
    expect(seoFileNameSchema.parse('LLMS-full.txt')).toBe('llms-full.txt');
    expect(seoFileNameSchema.safeParse('google1234abcd.html').success).toBe(true);
    expect(seoFileNameSchema.safeParse('feed.xml').success).toBe(true);
  });

  it('rejects paths, other types and the files the website makes itself', () => {
    for (const name of ['../etc/passwd', 'a/b.txt', 'script.js', 'robots.txt', 'sitemap.xml', '.env', 'x.txt.exe']) {
      expect(seoFileNameSchema.safeParse(name).success).toBe(false);
    }
  });

  it('needs content', () => {
    expect(saveSeoFileSchema.safeParse({ name: 'llms.txt', content: '' }).success).toBe(false);
    expect(saveSeoFileSchema.safeParse({ name: 'llms.txt', content: '# CityCalls' }).success).toBe(true);
  });
});

describe('Footer', () => {
  it('accepts the current footer as saved content', () => {
    expect(footerSchema.safeParse(FOOTER_DEFAULTS).success).toBe(true);
  });

  it('rejects unsafe links and links without a label', () => {
    expect(footerSchema.safeParse({ ...FOOTER_DEFAULTS, quickLinks: [{ label: 'X', href: 'javascript:alert(1)' }] }).success).toBe(false);
    expect(footerSchema.safeParse({ ...FOOTER_DEFAULTS, services: [{ label: '', href: '/x' }] }).success).toBe(false);
    expect(footerSchema.safeParse({ ...FOOTER_DEFAULTS, email: 'not-an-email' }).success).toBe(false);
  });
});
