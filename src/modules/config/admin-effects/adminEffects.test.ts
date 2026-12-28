import { adminEffectsSchema, DEFAULT_ADMIN_EFFECTS } from './adminEffects';

describe('Sidebar effects settings', () => {
  it('accepts the defaults', () => {
    expect(adminEffectsSchema.safeParse(DEFAULT_ADMIN_EFFECTS).success).toBe(true);
  });

  it('keeps the rocket / sky shot interval between 2 and 120 seconds, whole seconds', () => {
    for (const bad of [1, 121, 3.5]) {
      expect(adminEffectsSchema.safeParse({ ...DEFAULT_ADMIN_EFFECTS, rocketEverySec: bad }).success).toBe(false);
    }
    expect(adminEffectsSchema.safeParse({ ...DEFAULT_ADMIN_EFFECTS, skyshotEverySec: 120 }).success).toBe(true);
  });

  it('needs every switch and rejects unknown ones', () => {
    const withoutSnow: Partial<typeof DEFAULT_ADMIN_EFFECTS> = { ...DEFAULT_ADMIN_EFFECTS };
    delete withoutSnow.snow;
    expect(adminEffectsSchema.safeParse(withoutSnow).success).toBe(false);
    expect(adminEffectsSchema.safeParse({ ...DEFAULT_ADMIN_EFFECTS, confetti: true }).success).toBe(false);
  });
});
