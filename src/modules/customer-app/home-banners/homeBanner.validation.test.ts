import {
  createHomeBannerSchema,
  listHomeBannersQuerySchema,
  updateHomeBannerSchema,
} from './homeBanner.validation';

const validBanner = {
  tagLine: 'Trusted Professionals',
  titleLine1: 'AC Service',
  titleLine2: '& Repair',
  description: 'Expert technicians for cooling, gas refill and installation.',
  buttonText: 'Book a Service',
};

describe('Customer app home banner validation', () => {
  it('accepts a complete banner and applies defaults', () => {
    const result = createHomeBannerSchema.parse(validBanner);
    expect(result.sortOrder).toBe(0);
    expect(result.status).toBe('ACTIVE');
  });

  it('rejects a banner without its button text', () => {
    expect(createHomeBannerSchema.safeParse({ ...validBanner, buttonText: undefined }).success).toBe(false);
  });

  it('shows the button by default', () => {
    expect(createHomeBannerSchema.parse(validBanner).showButton).toBe(true);
  });

  it('allows a banner with its button hidden and no button text', () => {
    const result = createHomeBannerSchema.parse({ ...validBanner, buttonText: '', showButton: false });
    expect(result.showButton).toBe(false);
    expect(result.buttonText).toBe('');
    expect(createHomeBannerSchema.safeParse({ ...validBanner, buttonText: undefined, showButton: false }).success).toBe(true);
  });

  it('needs button text only while the button is shown, on update too', () => {
    expect(updateHomeBannerSchema.safeParse({ showButton: false, buttonText: '' }).success).toBe(true);
    expect(updateHomeBannerSchema.safeParse({ showButton: true, buttonText: '' }).success).toBe(false);
    expect(updateHomeBannerSchema.safeParse({ buttonText: '' }).success).toBe(false);
    expect(updateHomeBannerSchema.safeParse({ showButton: true, buttonText: 'Book Now' }).success).toBe(true);
  });

  it('accepts an uploaded local image path on update', () => {
    expect(updateHomeBannerSchema.safeParse({ image: '/uploads/development/APP_HOME_BANNER/id/image.webp' }).success).toBe(true);
  });

  it('rejects an image that is not an upload path or URL', () => {
    expect(updateHomeBannerSchema.safeParse({ image: 'banner.png' }).success).toBe(false);
  });

  it('links a banner to a service, and clears the link with an empty value', () => {
    expect(createHomeBannerSchema.parse({ ...validBanner, serviceId: '64b7f0c2a1b2c3d4e5f60718' }).serviceId).toBe('64b7f0c2a1b2c3d4e5f60718');
    expect(updateHomeBannerSchema.parse({ serviceId: '' }).serviceId).toBeNull();
    expect(updateHomeBannerSchema.safeParse({ serviceId: 'ac-repair' }).success).toBe(false);
  });

  it('rejects an empty update', () => {
    expect(updateHomeBannerSchema.safeParse({}).success).toBe(false);
  });

  it('rejects unknown list filters', () => {
    expect(listHomeBannersQuerySchema.safeParse({ website: 'help-now' }).success).toBe(false);
  });
});
