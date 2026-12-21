import { Document, Schema, Types, model } from 'mongoose';
import { ActorSnapshot } from '../../../../lib/actor';
import { PAGE_CONTENT_PATHS, PageContent } from '../location-pages/locationPage.model';

// Admin → Blog Section → Add Sub Location Page: an area inside a location
// page's city — e.g. Sector 62 for "Refrigerator Service in Noida" — at
// citycalls.in/<location page slug>/<slug>. Same hero, content and SEO as a
// location page; the service and city come from that location page.
export interface ISubLocationPage extends Document, PageContent {
  parentId: Types.ObjectId;
  // The area, e.g. "Sector 62" (the city is the location page's).
  location: string;
  // Unique within its location page.
  slug: string;
  createdBy?: ActorSnapshot;
  updatedBy?: ActorSnapshot;
  createdAt: Date;
  updatedAt: Date;
}

const subLocationPageSchema = new Schema<ISubLocationPage>(
  {
    parentId: { type: Schema.Types.ObjectId, ref: 'CityCallsLocationPage', required: true },
    location: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 160 },
    ...PAGE_CONTENT_PATHS,
  },
  { timestamps: true }
);

subLocationPageSchema.index({ parentId: 1, slug: 1 }, { unique: true });
subLocationPageSchema.index({ status: 1, parentId: 1 });

export const SubLocationPageModel = model<ISubLocationPage>('CityCallsSubLocationPage', subLocationPageSchema, 'cityCallsSubLocationPages');
