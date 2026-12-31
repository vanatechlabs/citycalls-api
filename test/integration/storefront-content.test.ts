import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../../src/app';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { ServiceModel } from '../../src/modules/catalog/catalog.model';
import { MasterModel } from '../../src/modules/config/master.model';
import { StorefrontConfigModel, StorefrontThemeModel } from '../../src/modules/customer-app/storefront/storefront.model';
import { createTheme, getPublicStorefront, updateTheme } from '../../src/modules/customer-app/storefront/storefront.service';
import { FileModel } from '../../src/modules/files/files.model';
import { UserModel } from '../../src/modules/users/users.model';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));
jest.mock('../../src/lib/permissionCache', () => ({ getDataScope: (role: string, _module: string, action: string) => (role !== 'CUSTOMER' ? 'ALL' : action === 'view' ? 'OWN' : undefined) }));

const HOUR = 3600_000;

describe('Customer app content', () => {
  jest.setTimeout(120000);
  let db: MongoMemoryReplSet;
  const app = createApp();
  const office: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'ADMIN' };
  const customer: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'CUSTOMER' };
  const as = (actor: AccessTokenPayload) => ({ Authorization: `Bearer ${signAccessToken(actor)}` });
  const base = '/api/v1/customer-app/storefront';
  const publicStorefront = async () => (await request(app).get('/api/v1/public/customer-app/storefront').expect(200)).body.data;

  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(db.getUri());
    await Promise.all([StorefrontThemeModel.init(), StorefrontConfigModel.init(), MasterModel.init()]);
  });
  afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
  beforeEach(async () => {
    for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
    await UserModel.create([
      { _id: office.sub, name: 'Office', mobile: '9000000101', passwordHash: 'unused', role: 'ADMIN' },
      { _id: customer.sub, name: 'Customer', mobile: '9000000001', passwordHash: 'unused', role: 'CUSTOMER' },
    ]);
  });

  async function category(key: string, extra: Record<string, unknown> = {}, services = 1) {
    const master = await MasterModel.create({ masterType: 'SERVICE_CATEGORY', key, label: key, ...extra });
    for (let i = 0; i < services; i += 1) await ServiceModel.create({ name: `${key} ${i}`, categoryId: master._id, active: true, pricing: { basePrice: 100 } });
    return master;
  }
  const picture = (master: { _id: Types.ObjectId | unknown }, url: string, extra: Record<string, unknown> = {}) => FileModel.create({
    category: 'CATALOG_IMAGE', entityType: 'MASTER', entityId: master._id, provider: 'LOCAL', key: url, url, mimeType: 'image/png', sizeBytes: 10, uploadedBy: office.sub, ...extra,
  });

  describe('categories', () => {
    it('lists the live masters in order, and leaves out hidden, switched-off and empty ones', async () => {
      const paint = await category('PAINTING', { sortOrder: 2 });
      const ac = await category('AC', { sortOrder: 1, meta: { icon: 'ac', appLayout: 'wide', appAction: { type: 'tab', value: 'clappro' }, businessCategory: 'HOME_APPLIANCES' } });
      await category('HIDDEN', { sortOrder: 0, meta: { appVisible: false } });
      await category('OFF', { sortOrder: 0, active: false });
      await category('EMPTY', { sortOrder: 0 }, 0);
      const unpublished = await category('UNPUBLISHED', { sortOrder: 0 });
      await ServiceModel.updateMany({ categoryId: unpublished._id }, { active: false });
      await picture(ac, '/uploads/old.png');
      await picture(ac, '/uploads/new.png');
      await picture(ac, '/uploads/removed.png', { deletedAt: new Date() });
      const data = await publicStorefront();
      expect(data.categories).toEqual([
        { id: ac.id, key: 'AC', label: 'AC', image: '/uploads/new.png', icon: 'ac', order: 0, visible: true, layout: 'wide', action: { type: 'tab', value: 'clappro' } },
        { id: paint.id, key: 'PAINTING', label: 'PAINTING', image: null, icon: null, order: 1, visible: true, layout: 'card', action: null },
      ]);
      expect(data).toMatchObject({ categoryLayout: { columns: 4, style: 'card' }, allTabCategories: true });
    });

    it('saves order and looks on the same master, without touching what Masters keeps there', async () => {
      const first = await category('FIRST', { sortOrder: 0, meta: { vertical: 'BEAUTY', businessCategory: 'HIGLOW' } });
      const second = await category('SECOND', { sortOrder: 1, meta: null });
      const body = { categories: [{ id: second.id, visible: true, icon: 'clean', layout: 'wide', action: null }, { id: first.id, visible: true, icon: null, layout: 'card', action: { type: 'search', value: 'facial' } }] };
      await request(app).put(`${base}/categories`).set(as(customer)).send(body).expect(403);
      const saved = await request(app).put(`${base}/categories`).set(as(office)).send(body).expect(200);
      expect(saved.body.data.map((row: { key: string }) => row.key)).toEqual(['SECOND', 'FIRST']);
      expect((await MasterModel.findById(first.id))!.toObject()).toMatchObject({ sortOrder: 1, meta: { vertical: 'BEAUTY', businessCategory: 'HIGLOW', appLayout: 'card', appAction: { type: 'search', value: 'facial' } } });
      expect((await publicStorefront()).categories.map((row: { key: string }) => row.key)).toEqual(['SECOND', 'FIRST']);

      // And the other way round: saving in Masters keeps the app settings.
      const master = `/api/v1/masters/SERVICE_CATEGORY/${first.id}`;
      await request(app).patch(master).set(as(office)).send({ label: 'Renamed', meta: { vertical: null, businessCategory: 'CLAPPRO' } }).expect(200);
      expect((await MasterModel.findById(first.id))!.meta).toEqual({ businessCategory: 'CLAPPRO', appVisible: true, appLayout: 'card', appAction: { type: 'search', value: 'facial' } });
      expect((await request(app).patch(master).set(as(office)).send({ meta: { businessCategory: 'NO_SUCH' } }).expect(422)).body.errors[0].message).toBe('Pick a business category from the list');
      await request(app).patch(master).set(as(office)).send({ meta: { appAction: { type: 'url', value: 'http://plain' } } }).expect(422);
    });

    it('tells the editor why customers don’t see a category', async () => {
      await category('A', { sortOrder: 0 });
      await category('B', { sortOrder: 1, meta: { appVisible: false } });
      await category('C', { sortOrder: 2 }, 0);
      await category('D', { sortOrder: 3, active: false });
      const { body } = await request(app).get(`${base}/categories`).set(as(office)).expect(200);
      expect(body.data.map((row: { notShown: string | null; services: number }) => [row.notShown, row.services])).toEqual([[null, 1], ['HIDDEN', 1], ['NO_SERVICES', 0], ['SWITCHED_OFF', 1]]);
      await request(app).put(`${base}/categories`).set(as(office)).send({ categories: [{ id: new Types.ObjectId().toString() }] }).expect(404);
      const twice = { id: body.data[0].id };
      await request(app).put(`${base}/categories`).set(as(office)).send({ categories: [twice, twice] }).expect(422);
    });
  });

  describe('home text', () => {
    const save = async (body: Record<string, unknown>) => {
      const { body: config } = await request(app).get(`${base}/config`).set(as(office)).expect(200);
      return request(app).put(`${base}/config`).set(as(office)).send({ version: config.data.version, ...body });
    };

    it('stays out of the way until it is saved, and copies the headline for released apps', async () => {
      expect((await save({ tabs: [{ id: 'all', label: 'All', kind: 'all', headline: 'Saved before' }] })).status).toBe(200);
      const before = await publicStorefront();
      expect(before).not.toHaveProperty('homeText');
      expect(before.tabs[0].headline).toBe('Saved before');

      expect((await save({ homeText: { headline: { text: 'Ghar ki har zaroorat', font: 'baloo', align: 'center' } }, categoryLayout: { columns: 3, style: 'circle' }, allTabCategories: false })).status).toBe(200);
      const after = await publicStorefront();
      expect(after.homeText.headline).toMatchObject({ text: 'Ghar ki har zaroorat', font: 'baloo', size: 25 });
      expect(after.tabs[0]).toMatchObject({ id: 'all', headline: 'Ghar ki har zaroorat' });
      expect(after).toMatchObject({ categoryLayout: { columns: 3, style: 'circle' }, allTabCategories: false });

      expect((await save({ homeText: null, categoryLayout: null })).status).toBe(200);
      const reset = await publicStorefront();
      expect(reset).not.toHaveProperty('homeText');
      expect(reset.tabs[0].headline).toBe('Saved before');
      expect(reset.categoryLayout).toEqual({ columns: 4, style: 'card' });
    });

    it('refuses markup', async () => {
      const response = await save({ homeText: { headline: { text: '<script>alert(1)</script>' } } });
      expect(response.status).toBe(422);
      expect(response.body.errors[0].message).toBe('Plain text only, without < or >');
    });
  });

  describe('festival schedule', () => {
    // How every app version picks the look of the All tab.
    const showing = async (now: Date) => {
      const storefront = await getPublicStorefront(now);
      const live = storefront.festivals.find((theme) => new Date(theme.startsAt!) <= now && now < new Date(theme.endsAt!));
      return live?.id ?? storefront.defaultThemeId;
    };

    it('starts and ends by itself in India time, and the higher priority wins an overlap', async () => {
      const start = new Date('2027-10-26T00:00:00+05:30');
      const end = new Date('2027-10-30T23:59:00+05:30');
      await createTheme({ key: 'normal', name: 'Normal', isDefault: true });
      await createTheme({ key: 'long', name: 'Long season', base: 'navratri', startsAt: new Date(start.getTime() - 48 * HOUR), endsAt: new Date(end.getTime() + 48 * HOUR), priority: 0 });
      await createTheme({ key: 'diwali-2027', name: 'Diwali', base: 'diwali', startsAt: start, endsAt: end, priority: 10 });
      await createTheme({ key: 'draft', name: 'Draft', base: 'chhath', startsAt: start, endsAt: end, priority: 100, active: false });
      expect(await showing(new Date(start.getTime() - 72 * HOUR))).toBe('normal');
      expect(await showing(new Date(start.getTime() - 1))).toBe('long');
      expect(await showing(start)).toBe('diwali-2027');
      expect(await showing(new Date(end.getTime() - 1))).toBe('diwali-2027');
      expect(await showing(end)).toBe('long');
      expect(await showing(new Date(end.getTime() + 48 * HOUR))).toBe('normal');
    });

    it('sends every colour of a newer look, so an app that doesn’t know it still draws it right', async () => {
      const colors = { onHeader: '#FFFFFF', accent: '#9CC9F5', onAccent: '#0B1733', surface: '#1B3566', onSurface: '#FFFFFF', tag: '#F2A33A', onTag: '#2A1600', panel: '#EEF4FC', panelBorder: '#7FA8DB', panelTitle: '#10264F', page: '#FFFFFF', pinnedBar: '#F3F7FD' };
      for (const look of ['shivratri', 'ramnavami', 'dussehra', 'karwachauth', 'chhath', 'gurunanak'] as const) {
        await createTheme({ key: look, name: look, base: look, header: ['#10264F', '#0B1733'], colors, effects: ['stars'], festive: true, startsAt: new Date(), endsAt: new Date(Date.now() + HOUR) });
      }
      const { festivals } = await getPublicStorefront();
      expect(festivals).toHaveLength(6);
      for (const theme of festivals) expect(theme).toMatchObject({ header: ['#10264F', '#0B1733'], ...colors, effects: ['stars'] });
    });

    it('fills in what a newer look leaves out, keeps the admin’s own colours, and leaves older looks alone', async () => {
      const when = { startsAt: new Date(), endsAt: new Date(Date.now() + HOUR) };
      await createTheme({ key: 'bare', name: 'Bare', base: 'dussehra', ...when });
      await createTheme({ key: 'mixed', name: 'Mixed', base: 'chhath', colors: { accent: '#ABCDEF' }, ...when });
      await createTheme({ key: 'old', name: 'Old', base: 'diwali', ...when });
      const { festivals } = await getPublicStorefront();
      const find = (id: string) => festivals.find((theme) => theme.id === id) as Record<string, unknown>;
      const keys = ['onHeader', 'accent', 'onAccent', 'surface', 'onSurface', 'tag', 'onTag', 'panel', 'panelBorder', 'panelTitle', 'page', 'pinnedBar'];
      for (const key of keys) expect(find('bare')[key]).toMatch(/^#[0-9A-F]{6}$/);
      expect(find('bare').header).toHaveLength(2);
      expect(find('mixed')).toMatchObject({ accent: '#ABCDEF', onHeader: '#FFFFFF' });
      // The apps know this one themselves.
      expect(find('old')).not.toHaveProperty('accent');
      expect(find('old')).not.toHaveProperty('header');
    });

    it('settles an overlap between equal priorities by the earlier start, and a switched-off winner gives way at once', async () => {
      const day = (text: string) => new Date(`${text}T00:00:00+05:30`);
      await createTheme({ key: 'normal', name: 'Normal', isDefault: true });
      const navratri = await createTheme({ key: 'navratri-2027', name: 'Navratri', base: 'navratri', startsAt: day('2027-09-29'), endsAt: day('2027-10-11'), priority: 1 });
      const dussehra = await createTheme({ key: 'dussehra-2027', name: 'Dussehra', base: 'dussehra', startsAt: day('2027-10-09'), endsAt: day('2027-10-11'), priority: 1 });
      const noon = new Date('2027-10-09T12:00:00+05:30');
      expect(await showing(noon)).toBe('navratri-2027');
      await updateTheme(String(dussehra._id), { priority: 2 });
      expect(await showing(noon)).toBe('dussehra-2027');
      await updateTheme(String(dussehra._id), { active: false });
      expect(await showing(noon)).toBe('navratri-2027');
      await updateTheme(String(navratri._id), { active: false });
      expect(await showing(noon)).toBe('normal');
    });
  });
});
