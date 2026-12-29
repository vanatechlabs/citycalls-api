import { createBlogSchema } from '../../city-calls/blogs/blogs.validation';
import { HIGLOW_DEFAULT_BLOGS } from './higlowBlogs.defaults';

describe('HiGlow default blogs', () => {
  it('are valid blog posts with unique slugs and full SEO fields', () => {
    const slugs = new Set<string>();
    for (const blog of HIGLOW_DEFAULT_BLOGS) {
      const { publishedAt, ...input } = blog;
      const parsed = createBlogSchema.safeParse(input);
      if (!parsed.success) throw new Error(`${blog.slug}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      expect(publishedAt).toBeInstanceOf(Date);
      expect(blog.metaTitle.length).toBeLessThanOrEqual(70);
      expect(blog.metaDescription.length).toBeGreaterThan(100);
      expect(blog.metaKeywords).not.toBe('');
      expect(JSON.parse(blog.schemaMarkup)['@type']).toBe('FAQPage');
      expect(slugs.has(blog.slug)).toBe(false);
      slugs.add(blog.slug);
    }
    expect(HIGLOW_DEFAULT_BLOGS.filter((b) => b.featured)).toHaveLength(1);
  });
});
