import { Schema, model } from 'mongoose';
import { IBlog, blogSchema } from '../../city-calls/blogs/blogs.model';

// Admin → Blogs → HiGlow: articles for the HiGlow website's /blogs. Same fields
// as the CityCalls blogs (same admin form), kept in their own collection so
// the two websites never mix.
const higlowBlogSchema = blogSchema.clone();
higlowBlogSchema.path('author').default('HiGlow Team');

export const HiGlowBlogModel = model<IBlog>('HiGlowBlog', higlowBlogSchema, 'higlowBlogs');

// One document: set once the website's original articles have been copied in,
// so deleting them all in admin doesn't bring them back.
const higlowBlogsMetaSchema = new Schema<{ _id: string; seeded: boolean }>({
  _id: { type: String, required: true },
  seeded: { type: Boolean, default: false },
});
export const HiGlowBlogsMetaModel = model('HiGlowBlogsMeta', higlowBlogsMetaSchema, 'higlowBlogsMeta');
export const HIGLOW_BLOGS_META_ID = 'blogs';
