import { Types } from 'mongoose';
import { connectTestDb, disconnectTestDb, clearTestDb } from '../setup/testDb';
import { PushCampaignModel } from '../../src/modules/notifications/pushCampaigns.model';
import { festivalForDay, festivalMessages, festivalsBetween } from '../../src/modules/notifications/festivalCalendar';
import { getFestivalAutopilot, planFestivalPushes, updateFestivalAutopilot } from '../../src/modules/notifications/festivalAutopilot';
import { AccessTokenPayload } from '../../src/lib/jwt';

jest.mock('../../src/lib/auditLog', () => ({ logActivity: jest.fn(async () => undefined) }));

describe('Festival autopilot', () => {
  jest.setTimeout(120000);
  const admin: AccessTokenPayload = { sub: new Types.ObjectId().toString(), role: 'SUPER_ADMIN' };
  const ist = (date: string, time = '00:00') => new Date(`${date}T${time}:00+05:30`);

  beforeAll(connectTestDb);
  afterAll(disconnectTestDb);
  beforeEach(clearTestDb);

  it('lists each festival once, with App Themes windows taking over the built-in ones', () => {
    const themes = [
      { key: 'christmas-2026', name: 'Christmas 2026', base: 'christmas', startsAt: ist('2026-12-18'), endsAt: ist('2026-12-27', '23:59') },
      { key: 'newyear-2026', name: 'New Year 2026', base: 'newyear', startsAt: ist('2026-12-29'), endsAt: ist('2027-01-02', '23:59') },
      { key: 'sankranti-2027', name: 'Makar Sankranti & Lohri 2027', base: 'sankranti', startsAt: ist('2027-01-13'), endsAt: ist('2027-01-16', '23:59') },
    ];
    const list = festivalsBetween('2026-12-20', '2027-01-31', themes);
    expect(list.map((o) => o.id)).toEqual(['christmas-2026', 'newyear-2027', 'sankranti-2027', 'republicday-2027']);
    expect(list[0]).toMatchObject({ source: 'THEME', themeName: 'Christmas 2026', start: '2026-12-18', end: '2026-12-27', mainDay: '2026-12-25' });
    expect(list[1]).toMatchObject({ mainDay: '2027-01-01', end: '2027-01-02' });
    expect(list[3]).toMatchObject({ source: 'CALENDAR', start: '2027-01-23', mainDay: '2027-01-26' });
  });

  it('counts down, greets both apps on the day, and follows up after', () => {
    const [christmas] = festivalsBetween('2026-12-20', '2026-12-20');
    expect(festivalMessages(christmas, '2026-12-18').customer.title).toBe('Christmas is coming 🎄');
    expect(festivalMessages(christmas, '2026-12-19').customer.title).toBe('Get ready for Christmas 🎄');
    expect(festivalMessages(christmas, '2026-12-22').customer.title).toBe('Christmas is 3 days away 🎄');
    expect(festivalMessages(christmas, '2026-12-23').customer.title).toBe('Christmas is 2 days away 🎄');
    expect(festivalMessages(christmas, '2026-12-24').customer.title).toBe('Christmas is tomorrow! 🎄');
    const day = festivalMessages(christmas, '2026-12-25');
    expect(day.phase).toBe('DAY');
    expect(day.customer.title).toBe('Merry Christmas! 🎄');
    expect(day.field?.body).toContain('Stay safe');
    expect(festivalMessages(christmas, '2026-12-26')).toMatchObject({ phase: 'AFTER', customer: { title: 'New Year guests coming? 🎉' } });

    // Two festivals on one day: the nearest one ahead speaks.
    const august = festivalsBetween('2027-08-16', '2027-08-16');
    expect(august.map((o) => o.key).sort()).toEqual(['independenceday', 'rakhi']);
    expect(festivalForDay('2027-08-16', august)?.key).toBe('rakhi');
    expect(festivalForDay('2027-08-15', august)?.key).toBe('independenceday');
  });

  it('plans each festival day once, and a skipped festival comes back when switched on again', async () => {
    const now = ist('2027-03-20', '07:30');
    // Holi 2027: 20th (2 days away), 21st (tomorrow), 22nd (the day, both apps).
    expect(await planFestivalPushes(now)).toBe(4);
    expect(await planFestivalPushes(now)).toBe(0);
    const holi = await PushCampaignModel.find({ festivalId: 'holi-2027' }).sort({ scheduledAt: 1, audience: 1 }).lean();
    expect(holi.map((c) => `${c.festivalDate} ${c.audience} ${c.title}`)).toEqual([
      '2027-03-20 CUSTOMER Holi is 2 days away 🎨',
      '2027-03-21 CUSTOMER Holi is tomorrow! 🎨',
      '2027-03-22 CUSTOMER Happy Holi! 🎨',
      '2027-03-22 VENDOR Happy Holi! 🎨',
    ]);
    expect(holi[0].scheduledAt.toISOString()).toBe(ist('2027-03-20', '09:00').toISOString());
    expect(holi.every((c) => c.status === 'SCHEDULED' && !c.createdBy)).toBe(true);

    const overview = await getFestivalAutopilot(now);
    const card = overview.festivals.find((f) => f.id === 'holi-2027')!;
    expect(card.days.map((d) => d.state)).toEqual(['NOT_SENT', 'SCHEDULED', 'SCHEDULED', 'SCHEDULED', 'PLANNED']);

    await updateFestivalAutopilot({ skip: { festivalId: 'holi-2027', skipped: true } }, admin);
    expect(await PushCampaignModel.countDocuments({ festivalId: 'holi-2027', status: 'SCHEDULED' })).toBe(0);
    expect(await planFestivalPushes(now)).toBe(0);

    await updateFestivalAutopilot({ skip: { festivalId: 'holi-2027', skipped: false }, sendTime: '10:30' }, admin);
    expect(await planFestivalPushes(now)).toBe(4);
    const back = await PushCampaignModel.findOne({ festivalId: 'holi-2027', festivalDate: '2027-03-21', status: 'SCHEDULED' }).lean();
    expect(back?.scheduledAt.toISOString()).toBe(ist('2027-03-21', '10:30').toISOString());

    // Field greeting off, then the whole autopilot off: nothing planned is left.
    await updateFestivalAutopilot({ fieldGreeting: false }, admin);
    expect(await PushCampaignModel.countDocuments({ festivalId: 'holi-2027', audience: 'VENDOR', status: 'SCHEDULED' })).toBe(0);
    await updateFestivalAutopilot({ enabled: false }, admin);
    expect(await PushCampaignModel.countDocuments({ autoKey: { $exists: true }, status: 'SCHEDULED' })).toBe(0);
    expect(await planFestivalPushes(now)).toBe(0);
  });
});
