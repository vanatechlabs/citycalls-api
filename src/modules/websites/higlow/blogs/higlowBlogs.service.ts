import { Types } from 'mongoose';
import { ActorSnapshot } from '../../../../lib/actor';
import { ConflictError, NotFoundError } from '../../../../lib/errors';
import { cleanBlogHtml, readingMinutes } from '../../city-calls/blogs/blogs.service';
import { CreateBlogInput, UpdateBlogInput } from '../../city-calls/blogs/blogs.validation';
import { HIGLOW_BLOGS_META_ID, HiGlowBlogModel, HiGlowBlogsMetaModel } from './higlowBlogs.model';
import { HIGLOW_DEFAULT_BLOGS } from './higlowBlogs.defaults';

// Admin → Blogs → HiGlow and the HiGlow website's /blogs pages.

const DEFAULT_AUTHOR = 'HiGlow Team';

// First admin open copies the website's articles in. Runs once: only the
// request that creates the meta document does the copying.
async function ensureSeeded() {
  const result = await HiGlowBlogsMetaModel.updateOne({ _id: HIGLOW_BLOGS_META_ID }, { $setOnInsert: { seeded: true } }, { upsert: true });
  if (result.upsertedCount === 1 && (await HiGlowBlogModel.estimatedDocumentCount()) === 0) {
    await HiGlowBlogModel.insertMany(HIGLOW_DEFAULT_BLOGS.map((blog) => ({ ...blog, content: cleanBlogHtml(blog.content) })));
  }
}

async function isSeeded() {
  return !!(await HiGlowBlogsMetaModel.findById(HIGLOW_BLOGS_META_ID).lean())?.seeded;
}

const LIST_FIELDS = 'title h1Title slug excerpt author category image imageAlt status featured publishedAt createdAt updatedAt updatedBy createdBy';
const PUBLIC_LIST_FIELDS = 'title slug excerpt author category image imageAlt featured publishedAt content';
const SORT = { featured: -1, publishedAt: -1, createdAt: -1 } as const;

// ── Admin ──────────────────────────────────────────────────────────────────
export async function listAdminHiGlowBlogs() {
  await ensureSeeded();
  return HiGlowBlogModel.find().sort(SORT).select(LIST_FIELDS).lean();
}

function assertId(id: string) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError('Blog not found');
}

export async function getAdminHiGlowBlog(id: string) {
  assertId(id);
  const blog = await HiGlowBlogModel.findById(id).select('-__v').lean();
  if (!blog) throw new NotFoundError('Blog not found');
  return blog;
}

async function assertSlugFree(slug: string, exceptId?: string) {
  const clash = await HiGlowBlogModel.findOne({ slug, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('_id').lean();
  if (clash) throw new ConflictError('Another HiGlow blog already uses this URL slug — please change it.', 'SLUG_TAKEN');
}

export async function createHiGlowBlog(data: CreateBlogInput, actor: ActorSnapshot) {
  await ensureSeeded();
  await assertSlugFree(data.slug);
  const created = await HiGlowBlogModel.create({
    ...data,
    // The shared form's default author is the CityCalls one.
    author: !data.author || data.author === 'CityCalls Team' ? DEFAULT_AUTHOR : data.author,
    content: cleanBlogHtml(data.content),
    publishedAt: data.status === 'PUBLISHED' ? new Date() : undefined,
    createdBy: actor,
    updatedBy: actor,
  });
  return created.toObject();
}

export async function updateHiGlowBlog(id: string, data: UpdateBlogInput, actor: ActorSnapshot) {
  assertId(id);
  const existing = await HiGlowBlogModel.findById(id).select('publishedAt').lean();
  if (!existing) throw new NotFoundError('Blog not found');
  if (data.slug) await assertSlugFree(data.slug, id);
  const update: Record<string, unknown> = { ...data, updatedBy: actor };
  if (data.content !== undefined) update.content = cleanBlogHtml(data.content);
  // Its date is the first time it goes live.
  if (data.status === 'PUBLISHED' && !existing.publishedAt) update.publishedAt = new Date();
  const updated = await HiGlowBlogModel.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).select('-__v').lean();
  if (!updated) throw new NotFoundError('Blog not found');
  return updated;
}

export async function deleteHiGlowBlog(id: string) {
  assertId(id);
  const deleted = await HiGlowBlogModel.findByIdAndDelete(id);
  if (!deleted) throw new NotFoundError('Blog not found');
}

// ── Website ────────────────────────────────────────────────────────────────
type DefaultBlog = (typeof HIGLOW_DEFAULT_BLOGS)[number];
const asPublic = (b: DefaultBlog) => ({ ...b, _id: b.slug, content: cleanBlogHtml(b.content) });

// Before Admin → Blogs → HiGlow is first opened, the website shows the originals.
export async function listPublicHiGlowBlogs() {
  const blogs = (await isSeeded())
    ? await HiGlowBlogModel.find({ status: 'PUBLISHED' }).sort(SORT).select(PUBLIC_LIST_FIELDS).lean()
    : HIGLOW_DEFAULT_BLOGS.filter((b) => b.status === 'PUBLISHED').map(asPublic);
  // The list needs the reading time, not the whole article.
  return blogs.map((blog) => {
    const { content, ...rest } = blog as typeof blog & { content: string };
    return {
      _id: rest._id, title: rest.title, slug: rest.slug, excerpt: rest.excerpt, author: rest.author, category: rest.category,
      image: rest.image, imageAlt: rest.imageAlt, featured: rest.featured, publishedAt: rest.publishedAt,
      readingMinutes: readingMinutes(content),
    };
  });
}

export async function getPublicHiGlowBlog(slug: string) {
  const wanted = slug.toLowerCase();
  if (!(await isSeeded())) {
    const blog = HIGLOW_DEFAULT_BLOGS.find((b) => b.slug === wanted && b.status === 'PUBLISHED');
    if (!blog) throw new NotFoundError('Blog not found');
    const full = asPublic(blog);
    return { ...full, readingMinutes: readingMinutes(full.content) };
  }
  const blog = await HiGlowBlogModel.findOne({ slug: wanted, status: 'PUBLISHED' })
    .select('-__v -createdBy -updatedBy -status')
    .lean();
  if (!blog) throw new NotFoundError('Blog not found');
  return { ...blog, readingMinutes: readingMinutes(blog.content) };
}
