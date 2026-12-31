import { readFileSync } from 'fs';
import path from 'path';
import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import { AccessTokenPayload, signAccessToken } from '../../src/lib/jwt';
import { contentMigrations } from '../../src/migrations/content.migrations';
import { ActivityLogModel } from '../../src/modules/audit/activityLog.model';
import { AppTextModel, AppTipModel, TipThemeModel } from '../../src/modules/app-content/appContent.model';
import { APP_TEXTS, TextApp } from '../../src/modules/app-content/appTexts.registry';
import { DEFAULT_TIP_STYLE } from '../../src/modules/app-content/tipStyle';
import { FileModel } from '../../src/modules/files/files.model';
import { UserModel } from '../../src/modules/users/users.model';
import { VendorAppConfigModel } from '../../src/modules/vendor-app/vendorApp.model';
import { clearTestDb, connectTestDb, disconnectTestDb } from '../setup/testDb';

// SUPPORT may only look at marketing pages, SALES may not even do that.
jest.mock('../../src/lib/permissionCache', () => ({
  loadPermissionCache: jest.fn(async () => undefined),
  getDataScope: (role: string, _module: string, action: string) => (['SUPER_ADMIN', 'ADMIN'].includes(role) || (role === 'SUPPORT' && action === 'view') ? 'ALL' : undefined),
}));

const HOUR = 3600_000;
const style = { from: '#101010', to: '#202020', text: '#FFFFFF', accent: '#FFCC00', pattern: 'dots', finish: 'glass' };
const oldBanner = { tag: 'Tip', title: 'Smile at the door', body: 'It helps', imageUrl: 'https://old.example/pic.jpg', active: true, order: 0 };

describe('Tips and app texts', () => {
  jest.setTimeout(120000);
  const app = createApp();
  let people = 0;
  async function person(role: string) {
    const actor = { sub: new Types.ObjectId().toString(), role } as AccessTokenPayload;
    await UserModel.create({ _id: actor.sub, name: role, mobile: String(9000000000 + ++people), passwordHash: 'x', role, status: 'ACTIVE' });
    return { Authorization: `Bearer ${signAccessToken(actor)}` };
  }
  let boss: { Authorization: string };
  let admin: { Authorization: string };
  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object, as = admin) => request(app)[method](`/api/v1${url}`).set(as).send(body);
  const content = async () => (await request(app).get('/api/v1/public/customer-app/content').expect(200)).body.data;
  const newTip = async (body: object) => (await api('post', '/customer-app/tips', body).expect(201)).body.data;
  const show = (mode: string) => api('put', '/customer-app/tips/settings', { mode }).expect(200);

  beforeAll(async () => { await connectTestDb(); await Promise.all([TipThemeModel.init(), AppTextModel.init()]); });
  afterAll(disconnectTestDb);
  beforeEach(async () => { await clearTestDb(); boss = await person('SUPER_ADMIN'); admin = await person('ADMIN'); });

  describe('tips', () => {
    it('changes nothing in the app until the office switches it on', async () => {
      expect(await content()).toEqual({ tipSettings: { mode: 'FEATURED', order: 'FEATURED_FIRST', title: 'Tips for you', autoplay: true }, tips: [], texts: {} });
      await newTip({ title: 'Clean the filter', active: true });
      expect((await content()).tips).toEqual([]);
    });

    it('sends only tips that are on now, in the office’s order', async () => {
      const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
      const first = await newTip({ title: 'First', active: true });
      await newTip({ title: 'Draft' });
      await newTip({ title: 'Over', active: true, endsAt: at(-1) });
      await newTip({ title: 'Later', active: true, startsAt: at(1) });
      const now = await newTip({ title: 'Now', active: true, startsAt: at(-1), endsAt: at(1) });
      await show('BOTH');
      expect((await content()).tips.map((tip: { title: string }) => tip.title)).toEqual(['First', 'Now']);
      await api('post', '/customer-app/tips/reorder', { ids: [now._id, first._id] }).expect(200);
      expect((await content()).tips.map((tip: { title: string }) => tip.title)).toEqual(['Now', 'First']);
      const list = (await api('get', '/customer-app/tips').expect(200)).body.data;
      expect(list.map((tip: { title: string; state: string }) => [tip.title, tip.state])).toEqual([['Now', 'LIVE'], ['First', 'LIVE'], ['Draft', 'OFF'], ['Over', 'ENDED'], ['Later', 'SCHEDULED']]);
      await api('patch', `/customer-app/tips/${now._id}`, { active: false }).expect(200);
      expect((await content()).tips.map((tip: { title: string }) => tip.title)).toEqual(['First']);
    });

    it('sends the exact shape the app reads', async () => {
      const tip = await newTip({ tag: 'AC', title: 'Clean it', body: 'Monthly', layout: 'tall', imagePosition: 'left', tabs: ['all', 'cat:64b000000000000000000001'], active: true, button: { text: 'Book', action: { type: 'search', value: 'AC' } } });
      await api('put', '/customer-app/tips/settings', { mode: 'TIPS', order: 'TIPS_FIRST', title: 'Good to know', autoplay: false }).expect(200);
      expect(await content()).toEqual({
        tipSettings: { mode: 'TIPS', order: 'TIPS_FIRST', title: 'Good to know', autoplay: false },
        tips: [{ id: tip._id, tag: 'AC', title: 'Clean it', body: 'Monthly', image: null, imagePosition: 'left', layout: 'tall', style: DEFAULT_TIP_STYLE, button: { text: 'Book', action: { type: 'search', value: 'AC' } }, tabs: ['all', 'cat:64b000000000000000000001'] }],
        texts: {},
      });
    });

    it('sends finished colours for an own theme, also after the theme changed', async () => {
      const theme = (await api('post', '/customer-app/tip-themes', { name: 'Ours', style: { ...style, from: '#abcdef' } }).expect(201)).body.data;
      const tip = await newTip({ title: 'Themed', active: true, themeId: theme._id });
      await show('TIPS');
      expect((await content()).tips[0].style).toEqual({ ...style, from: '#ABCDEF' });
      await api('patch', `/customer-app/tip-themes/${theme._id}`, { style }).expect(200);
      expect((await content()).tips[0].style).toEqual(style);
      // Own colours take over from the theme, and give way to it again.
      await api('patch', `/customer-app/tips/${tip._id}`, { style: { ...style, text: '#000000' } }).expect(200);
      expect((await content()).tips[0].style.text).toBe('#000000');
      expect((await api('patch', `/customer-app/tips/${tip._id}`, { themeId: theme._id }).expect(200)).body.data).toMatchObject({ themeId: theme._id, style: null, finishedStyle: style });
    });

    it.each([
      ['HTML', { title: '<b>Hi</b>' }], ['a long title', { title: 'x'.repeat(61) }], ['no title', { body: 'Only text' }],
      ['a colour name', { title: 'Tip', style: { ...style, from: 'red' } }], ['a see-through colour', { title: 'Tip', style: { ...style, from: '#11223344' } }],
      ['an unknown pattern', { title: 'Tip', style: { ...style, pattern: 'skulls' } }], ['an unknown action', { title: 'Tip', button: { text: 'Go', action: { type: 'explode' } } }],
      ['a button that opens nothing', { title: 'Tip', button: { text: 'Go', action: { type: 'none' } } }], ['a script link', { title: 'Tip', button: { text: 'Go', action: { type: 'url', value: 'javascript:alert(1)' } } }],
      ['a service button without a service', { title: 'Tip', button: { text: 'Go', action: { type: 'service' } } }],
      ['theme and own colours together', { title: 'Tip', themeId: '64b000000000000000000001', style }], ['a theme that isn’t there', { title: 'Tip', themeId: '64b000000000000000000001' }],
      ['an end before the start', { title: 'Tip', startsAt: '2027-01-02', endsAt: '2027-01-01' }], ['an unknown field', { title: 'Tip', html: 'x' }],
    ])('refuses %s', async (_what, body) => {
      await api('post', '/customer-app/tips', body).expect(422);
      expect(await AppTipModel.countDocuments()).toBe(0);
    });

    it('takes pictures only from our own uploads', async () => {
      const file = (url: string, extra = {}) => FileModel.create({ category: 'APP_STOREFRONT_IMAGE', entityType: 'APP_STOREFRONT', entityId: new Types.ObjectId(), provider: 'LOCAL', key: url, url, mimeType: 'image/png', sizeBytes: 9, uploadedBy: new Types.ObjectId(), ...extra });
      await file('/uploads/ok.png');
      await file('/uploads/gone.png', { deletedAt: new Date() });
      await file('/uploads/id-card.png', { category: 'VENDOR_DOCUMENT' });
      for (const image of ['https://elsewhere.example/a.png', '/uploads/unknown.png', '/uploads/gone.png', '/uploads/id-card.png', 'https://elsewhere.example/uploads/ok.png', 'data:image/png;base64,AA']) {
        const res = await api('post', '/customer-app/tips', { title: 'Tip', image }).expect(422);
        expect(res.body.errors[0].code).toBe('NOT_OUR_IMAGE');
      }
      const tip = await newTip({ title: 'Tip', image: '/uploads/ok.png' });
      expect(tip.image).toBe('/uploads/ok.png');
      // The same upload by its full address on this server.
      const full = await request(app).patch(`/api/v1/customer-app/tips/${tip._id}`).set(admin).set('Host', 'api.test').send({ image: 'https://api.test/uploads/ok.png' }).expect(200);
      expect(full.body.data.image).toBe('https://api.test/uploads/ok.png');
    });

    it('asks for the right permission, and a Super Admin for deleting', async () => {
      const viewer = await person('SUPPORT');
      const nobody = await person('SALES');
      const tip = await newTip({ title: 'Tip' });
      await api('get', '/customer-app/tips', undefined, viewer).expect(200);
      await api('get', '/app-content/texts?app=customer', undefined, viewer).expect(200);
      for (const url of ['/customer-app/tips', '/customer-app/tips/settings', '/customer-app/tip-themes', '/app-content/texts?app=vendor']) {
        await api('get', url, undefined, nobody).expect(403);
        await request(app).get(`/api/v1${url}`).expect(401);
      }
      await api('post', '/customer-app/tips', { title: 'Mine' }, viewer).expect(403);
      await api('patch', `/customer-app/tips/${tip._id}`, { title: 'Mine' }, viewer).expect(403);
      await api('put', '/customer-app/tips/settings', { mode: 'TIPS' }, viewer).expect(403);
      await api('put', '/app-content/texts?app=customer', { texts: { 'login.title': 'Hi' } }, viewer).expect(403);
      await api('delete', `/customer-app/tips/${tip._id}`).expect(403);
      await api('delete', `/customer-app/tips/${tip._id}`, undefined, boss).expect(200);
      await api('delete', `/customer-app/tips/${tip._id}`, undefined, boss).expect(404);
      await api('patch', '/customer-app/tips/nonsense', { title: 'Mine' }).expect(404);
      expect((await ActivityLogModel.find({ entityType: 'APP_TIP' }).sort({ _id: 1 }).lean()).map((row) => row.action)).toEqual(['APP_TIP_CREATED', 'APP_TIP_DELETED']);
    });

    it('keeps a theme that a tip or a partner banner wears', async () => {
      const theme = (await api('post', '/customer-app/tip-themes', { name: 'Ours', style }).expect(201)).body.data;
      expect((await api('post', '/customer-app/tip-themes', { name: 'OURS', style }).expect(409)).body.errors[0].code).toBe('DUPLICATE_THEME');
      const tip = await newTip({ title: 'Tip', themeId: theme._id });
      await api('put', '/vendor-app/settings', { banners: [{ title: 'Banner', themeId: theme._id }] }).expect(200);
      expect((await api('get', '/customer-app/tip-themes').expect(200)).body.data[0].usedBy).toBe(2);
      const refused = () => api('delete', `/customer-app/tip-themes/${theme._id}`, undefined, boss);
      expect((await refused().expect(409)).body.errors[0].code).toBe('THEME_IN_USE');
      await api('patch', `/customer-app/tips/${tip._id}`, { themeId: null }).expect(200);
      expect((await refused().expect(409)).body.errors[0].message).toMatch(/One card uses/);
      await api('put', '/vendor-app/settings', { banners: [] }).expect(200);
      await refused().expect(200);
    });
  });

  describe('partner app settings', () => {
    const config = async () => (await api('get', '/vendor-app/config').expect(200)).body.data;

    it('gives the released app exactly what it reads today', async () => {
      await VendorAppConfigModel.create({ key: 'default', supportPhone: '9876543210', banners: [oldBanner, { ...oldBanner, title: 'Off', active: false }] });
      const data = await config();
      expect(data).toMatchObject({ supportPhone: '9876543210', supportWhatsapp: null });
      expect(data.acceptMinutes).toEqual(expect.any(Number));
      const { id, tag, title, body, imageUrl, ...added } = data.banners[0];
      expect(data.banners).toHaveLength(1);
      expect({ id, tag, title, body, imageUrl }).toEqual({ id: expect.any(String), tag: 'Tip', title: 'Smile at the door', body: 'It helps', imageUrl: 'https://old.example/pic.jpg' });
      expect(added).toEqual({ style: null, layout: 'wide', imagePosition: 'background', button: null });
      expect(data.texts).toEqual({});
      const home = { order: ['upcoming', 'location', 'banners', 'performance', 'payouts', 'help'], hidden: [], titles: {} };
      expect(data.home).toEqual(home);
      expect((await request(app).get('/api/v1/public/vendor-app/info').expect(200)).body.data).toEqual({ signupsOpen: true, supportPhone: '9876543210', texts: {}, home });
    });

    it('sends banners with their finished look and button', async () => {
      await VendorAppConfigModel.create({ key: 'default', banners: [oldBanner] });
      const banner = { title: 'New', style, layout: 'tall', imagePosition: 'left', button: { text: 'Open', action: { type: 'payouts' } } };
      // The picture that was there already stays allowed; a new one from outside is not.
      await api('put', '/vendor-app/settings', { banners: [banner, { title: 'Kept', imageUrl: oldBanner.imageUrl }] }).expect(200);
      expect((await config()).banners).toMatchObject([{ ...banner, imageUrl: null }, { title: 'Kept', imageUrl: oldBanner.imageUrl, style: null }]);
      await api('put', '/vendor-app/settings', { banners: [{ title: 'New', imageUrl: 'https://elsewhere.example/a.png' }] }).expect(422);
      await api('put', '/vendor-app/settings', { banners: [{ title: 'New', button: { text: 'Go', action: { type: 'tab', value: 'all' } } }] }).expect(422);
      await api('put', '/vendor-app/settings', { banners: [{ title: '<i>New</i>' }] }).expect(422);
      expect((await config()).banners).toHaveLength(2);
    });

    it('orders, renames and hides home sections, but never the jobs', async () => {
      await api('put', '/vendor-app/settings', { home: { order: ['banners', 'upcoming'], hidden: ['help'], titles: { banners: 'Office news', payouts: '' } } }).expect(200);
      expect((await config()).home).toEqual({ order: ['banners', 'upcoming', 'location', 'performance', 'payouts', 'help'], hidden: ['help'], titles: { banners: 'Office news' } });
      const res = await api('put', '/vendor-app/settings', { home: { hidden: ['upcoming'] } }).expect(422);
      expect(res.body.errors[0].message).toMatch(/can’t be hidden/);
      await api('put', '/vendor-app/settings', { home: { order: ['banners', 'banners'] } }).expect(422);
      await api('put', '/vendor-app/settings', { home: { order: ['ads'] } }).expect(422);
      // Even if the database says so.
      await VendorAppConfigModel.updateOne({ key: 'default' }, { $set: { 'home.hidden': ['upcoming', 'help'] } });
      expect((await config()).home.hidden).toEqual(['help']);
      // Saving something else leaves the home screen alone.
      await api('put', '/vendor-app/settings', { signupsOpen: false }).expect(200);
      expect((await config()).home.titles).toEqual({ banners: 'Office news' });
    });
  });

  describe('texts', () => {
    const save = (textApp: TextApp, texts: Record<string, string | null>) => api('put', `/app-content/texts?app=${textApp}`, { texts });
    const valueOf = (res: request.Response, key: string) => res.body.data.texts.find((text: { key: string }) => text.key === key).value;

    it('sends only changed texts, and goes back to the built-in one', async () => {
      expect(valueOf(await save('customer', { 'login.title': '  Namaste!  ', 'login.subtitle': APP_TEXTS.customer.find((t) => t.key === 'login.subtitle')!.builtIn }).expect(200), 'login.title')).toBe('Namaste!');
      await save('vendor', { 'login.title': 'Hello partner', 'reasons.decline': 'Too far\r\n\n  Busy  ' }).expect(200);
      expect((await content()).texts).toEqual({ 'login.title': 'Namaste!' });
      expect((await request(app).get('/api/v1/public/vendor-app/info')).body.data.texts).toEqual({ 'login.title': 'Hello partner', 'reasons.decline': 'Too far\nBusy' });
      expect(valueOf(await save('customer', { 'login.title': null }).expect(200), 'login.title')).toBeNull();
      expect((await content()).texts).toEqual({});
      const log = await ActivityLogModel.find({ action: 'APP_TEXTS_UPDATED' }).sort({ _id: 1 }).lean();
      expect(log.map((row) => row.newValue)).toEqual([{ 'login.title': 'Namaste!' }, { 'login.title': 'Hello partner', 'reasons.decline': 'Too far\nBusy' }, { 'login.title': null }]);
    });

    it.each([
      ['an unknown key', { 'login.secret': 'x' }], ['an empty text', { 'login.title': '   ' }], ['a text that is too long', { 'login.title': 'x'.repeat(41) }],
      ['HTML', { 'login.title': '<script>' }], ['a database command as key', { '$set.login': 'x' }], ['nothing', {}],
    ])('refuses %s', async (_what, texts) => {
      await save('customer', texts as Record<string, string>).expect(422);
      expect(await AppTextModel.countDocuments()).toBe(0);
    });

    it('needs to know which app', async () => { await api('get', '/app-content/texts?app=website').expect(422); });

    it('has the same list as the file the app developers read', () => {
      const file = readFileSync(path.join(__dirname, '../../../documents/coordination/14-app-content-keys.md'), 'utf8');
      const plain = (cell: string) => cell.trim().replace(/<br>/g, '\n').replace(/\\\|/g, '|');
      for (const [name, textApp] of [['Customer app', 'customer'], ['Vendor app', 'vendor']] as const) {
        const part = file.split(`## ${name}`)[1].split('\n## ')[0];
        const rows = part.split('\n').filter((line) => /^\| [a-z]\w*\.\w+ \|/.test(line)).map((line) => line.split(/(?<!\\)\|/).slice(1, -1).map(plain));
        expect(rows).toEqual(APP_TEXTS[textApp].map((text) => [text.key, text.screen, text.label, text.builtIn, String(text.maxLength), text.kind]));
      }
    });

    it('can save every built-in text as it is', async () => {
      for (const textApp of ['customer', 'vendor'] as const) {
        expect(new Set(APP_TEXTS[textApp].map((text) => text.key)).size).toBe(APP_TEXTS[textApp].length);
        await save(textApp, Object.fromEntries(APP_TEXTS[textApp].map((text) => [text.key, text.builtIn]))).expect(200);
      }
      expect(await AppTextModel.countDocuments()).toBe(0);
    });
  });

  it('loads the ready-made tips once with the setup button, switched off, and the button is gone', async () => {
    const mine = () => contentMigrations.map((step) => step.id);
    const waiting = async () => (await api('get', '/setup', undefined, boss).expect(200)).body.data.steps.map((step: { id: string }) => step.id).filter((id: string) => mine().includes(id));
    // The office already made a theme of the same name: it stays as it is.
    await api('post', '/customer-app/tip-themes', { name: 'ocean blue', style }).expect(201);
    expect(await waiting()).toEqual(mine());
    await api('post', '/setup/run', undefined, boss).expect(200);
    expect(await waiting()).toEqual([]);
    const [themes, tips] = await Promise.all([TipThemeModel.find().lean(), AppTipModel.find().lean()]);
    expect(themes).toHaveLength(8);
    expect(themes.find((theme) => theme.name === 'ocean blue')!.style).toEqual(style);
    expect(tips).toHaveLength(6);
    expect(tips.every((tip) => !tip.active && tip.themeId)).toBe(true);
    await show('TIPS');
    expect((await content()).tips).toEqual([]);
    // Every draft passes the same checks as a tip typed by hand, and running again adds nothing.
    for (const tip of tips) await api('patch', `/customer-app/tips/${tip._id}`, { tag: tip.tag, title: tip.title, body: tip.body, button: tip.button, active: true }).expect(200);
    await contentMigrations[0].up();
    expect([await TipThemeModel.countDocuments(), await AppTipModel.countDocuments()]).toEqual([8, 6]);
    expect((await content()).tips).toHaveLength(6);
  });
});
