import { AppTipModel, TipThemeModel } from '../modules/app-content/appContent.model';
import { STARTER_TIP_THEMES, STARTER_TIPS } from '../modules/app-content/starterTips';
import type { Migration } from './runner';

/** Adds what isn't there yet, by name; anything the office has already stays as it is. */
async function loadStarterTips() {
  let themes = 0;
  for (const { name, style } of STARTER_TIP_THEMES) {
    // The same rule as the unique index: "ocean blue" is "Ocean Blue".
    const added = await TipThemeModel.updateOne({ name }, { $setOnInsert: { name, style } }, { upsert: true, collation: { locale: 'en', strength: 2 } });
    themes += added.upsertedCount;
  }
  const idOf = new Map((await TipThemeModel.find({ name: { $in: STARTER_TIP_THEMES.map((theme) => theme.name) } }).collation({ locale: 'en', strength: 2 }).select('name').lean()).map((theme) => [theme.name.toLowerCase(), theme._id]));
  let order = ((await AppTipModel.findOne().sort({ order: -1 }).select('order').lean())?.order ?? -1) + 1;
  let tips = 0;
  for (const { theme, ...tip } of STARTER_TIPS) {
    const added = await AppTipModel.updateOne({ title: tip.title }, { $setOnInsert: { ...tip, themeId: idOf.get(theme.toLowerCase()) ?? null, active: false, order } }, { upsert: true, setDefaultsOnInsert: true });
    tips += added.upsertedCount;
    order += added.upsertedCount;
  }
  return { themes, tips };
}

export const contentMigrations: Migration[] = [
  {
    id: '2026-12-31-starter-tips',
    description: 'Ready-made tip themes and draft tips',
    up: loadStarterTips,
    starter: {
      title: '8 ready-made tip themes and 6 draft tips for the customer app (switched off until you turn them on)',
      needed: async () => !(await AppTipModel.exists({ title: { $in: STARTER_TIPS.map((tip) => tip.title) } })),
    },
  },
];
