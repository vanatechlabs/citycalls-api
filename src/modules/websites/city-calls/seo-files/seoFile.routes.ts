import { NextFunction, Request, Response, Router } from 'express';
import { resolveActor } from '../../../../lib/actor';
import { sendSuccess } from '../../../../lib/apiResponse';
import { NotFoundError } from '../../../../lib/errors';
import { authMiddleware } from '../../../../middleware/auth.middleware';
import { requirePermission, ScopedRequest } from '../../../../middleware/permission.middleware';
import { validate } from '../../../../middleware/validate.middleware';
import { getLlmsTxt, LLMS_FILE } from './llmsTxt';
import { SeoFileModel } from './seoFile.model';
import { extensionOf, saveSeoFileSchema, SEO_FILE_TYPES, seoFileNameParamSchema } from './seoFile.validation';

// Admin → SEO Manager → Advanced SEO → SEO Files.
const router = Router();
const basePath = '/websites/city-calls/seo-files';

// Website: the raw file, served by citycalls.in at /<name>. llms.txt is made
// from the live data unless one has been uploaded.
router.get(
  '/public/websites/city-calls/seo-files/:name',
  validate(seoFileNameParamSchema, 'params'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const name = req.params.name as string;
      const file = await SeoFileModel.findOne({ name }).select('content').lean();
      const content = file?.content ?? (name === LLMS_FILE ? await getLlmsTxt() : null);
      if (!content) throw new NotFoundError('File not found');
      res
        .status(200)
        .set('Content-Type', SEO_FILE_TYPES[extensionOf(name)])
        .set('X-Content-Type-Options', 'nosniff')
        // Uploaded HTML runs on the site's own domain: no scripts, no same-origin access.
        .set('Content-Security-Policy', 'sandbox')
        .send(content);
    } catch (error) {
      next(error);
    }
  }
);

router.get(basePath, authMiddleware, requirePermission('marketing', 'view'), async (_req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const files = await SeoFileModel.find().select('name sizeBytes updatedBy updatedAt').sort({ name: 1 }).lean();
    sendSuccess(res, files, 'SEO files fetched successfully');
  } catch (error) {
    next(error);
  }
});

// Upload = create, or replace the file with the same name.
router.put(basePath, authMiddleware, requirePermission('marketing', 'edit'), validate(saveSeoFileSchema), async (req: ScopedRequest, res: Response, next: NextFunction) => {
  try {
    const { name, content } = req.body as { name: string; content: string };
    const actor = await resolveActor(req.user?.sub);
    const file = await SeoFileModel.findOneAndUpdate(
      { name },
      { $set: { content, sizeBytes: Buffer.byteLength(content, 'utf8'), updatedBy: actor }, $setOnInsert: { name } },
      { upsert: true, new: true }
    ).select('name sizeBytes updatedBy updatedAt').lean();
    sendSuccess(res, file, 'SEO file saved successfully');
  } catch (error) {
    next(error);
  }
});

router.delete(
  `${basePath}/:name`,
  authMiddleware,
  requirePermission('marketing', 'edit'),
  validate(seoFileNameParamSchema, 'params'),
  async (req: ScopedRequest, res: Response, next: NextFunction) => {
    try {
      const deleted = await SeoFileModel.findOneAndDelete({ name: req.params.name as string });
      if (!deleted) throw new NotFoundError('File not found');
      sendSuccess(res, { name: deleted.name }, 'SEO file deleted successfully');
    } catch (error) {
      next(error);
    }
  }
);

export default router;
