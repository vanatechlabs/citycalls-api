import { menuAccessGuard } from './middleware/menuAccess.middleware';
import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'path';
import { corsOrigins, env } from './config/env';
import { errorHandler, notFoundHandler, requestIdMiddleware } from './middleware/error.middleware';
import { generalApiRateLimit } from './middleware/rateLimit.middleware';
import authRoutes from './modules/auth/auth.routes';
import usersRoutes from './modules/users/users.routes';
import organizationRoutes from './modules/organization/organization.routes';
import configRoutes from './modules/config/config.routes';
import employeesRoutes from './modules/employees/employees.routes';
import vendorsRoutes from './modules/vendors/vendors.routes';
import customersRoutes from './modules/customers/customers.routes';
import customerProfilesRoutes from './modules/customer-profiles/customerProfile.routes';
import catalogRoutes from './modules/catalog/catalog.routes';
import callsRoutes from './modules/calls/calls.routes';
import leadsRoutes from './modules/leads/leads.routes';
import serviceRequestsRoutes from './modules/service-requests/serviceRequests.routes';
import filesRoutes from './modules/files/files.routes';
import serviceVisitsRoutes from './modules/field-execution/serviceVisits.routes';
import financeRoutes from './modules/finance/finance.routes';
import documentRoutes from './modules/finance/document.routes';
import estimateRecoveryRoutes from './modules/finance/estimateRecovery.routes';
import gatewayRoutes, { gatewayWebhook } from './modules/finance/gatewayPayments.routes';
import vendorFinanceRoutes from './modules/vendors/vendorFinance.routes';
import vendorAppRoutes from './modules/vendor-app/vendorApp.routes';
import appReleasesRoutes from './modules/app-releases/appReleases.routes';
import happyCallsRoutes from './modules/follow-up/happyCalls.routes';
import notificationsRoutes from './modules/notifications/notifications.routes';
import campaignsRoutes from './modules/marketing/campaigns.routes';
import aiRoutes from './modules/ai/ai.routes';
import reportsRoutes from './modules/reports/reports.routes';
import dashboardRoutes from './modules/dashboard/dashboard.routes';
import exportRoutes from './modules/import-export/export.routes';
import importRoutes from './modules/import-export/import.routes';
import auditRoutes from './modules/audit/audit.routes';
import searchRoutes from './modules/search/search.routes';
import geoRoutes from './modules/geo/geo.routes';
import complaintsRoutes from './modules/complaints/complaints.routes';
import dispatchRoutes from './modules/dispatch/dispatch.routes';
import performanceRoutes from './modules/performance/performance.routes';
import skillsRoutes from './modules/skills/skills.routes';
import onboardingRoutes from './modules/onboarding/onboarding.routes';
import payoutsRoutes from './modules/payouts/payouts.routes';
import timeSlotsRoutes from './modules/time-slots/timeSlots.routes';
import customerWorkspaceRoutes from './modules/customer-profiles/customerWorkspace.routes';
import { superAdminDeleteGuard } from './middleware/superAdminDelete.middleware';
import appointmentSlotsRoutes from './modules/appointment-slots/appointmentSlots.routes';
import customerAppHomeBannerRoutes from './modules/customer-app/home-banners/homeBanner.routes';
import customerAppSalonBannerRoutes from './modules/customer-app/salon-banners/salonBanner.routes';
import customerAppHelpNowBannerRoutes from './modules/customer-app/helpnow-banners/helpNowBanner.routes';
import setupRoutes from './modules/setup/setup.routes';
import appContentRoutes from './modules/app-content/appContent.routes';
import customerAppStorefrontRoutes from './modules/customer-app/storefront/storefront.routes';
import cityCallsHomeHeroRoutes from './modules/websites/city-calls/home-page/hero-carousel/heroSlide.routes';
import cityCallsHomeOffersRoutes from './modules/websites/city-calls/home-page/offers/offers.routes';
import cityCallsHomeFeaturesRoutes from './modules/websites/city-calls/home-page/features/features.routes';
import cityCallsHomeAboutRoutes from './modules/websites/city-calls/home-page/about/about.routes';
import cityCallsHomePopularPackagesRoutes from './modules/websites/city-calls/home-page/popular-packages/popularPackages.routes';
import cityCallsHomeOurServicesRoutes from './modules/websites/city-calls/home-page/our-services/ourServices.routes';
import cityCallsHomeCountersRoutes from './modules/websites/city-calls/home-page/counters/counters.routes';
import serverAssetsRoutes from './modules/server-assets/serverAssets.routes';
import enquiriesRoutes from './modules/enquiries/enquiries.routes';
import callEnquiryRoutes from './modules/call-enquiries/callEnquiry.routes';
import cityCallsHomeTestimonialsRoutes from './modules/websites/city-calls/home-page/testimonials/testimonials.routes';
import cityCallsBlogsRoutes from './modules/websites/city-calls/blogs/blogs.routes';
import cityCallsLocationPagesRoutes from './modules/websites/city-calls/location-pages/locationPage.routes';
import cityCallsCityCardsRoutes from './modules/websites/city-calls/city-cards/cityCards.routes';
import cityCallsSubLocationPagesRoutes from './modules/websites/city-calls/sub-location-pages/subLocationPage.routes';
import cityCallsAllServicesRoutes from './modules/websites/city-calls/all-services/allServices.routes';
import cityCallsHomeFaqRoutes from './modules/websites/city-calls/home-page/faq/faq.routes';
import cityCallsHomeKeyFeaturesRoutes from './modules/websites/city-calls/home-page/key-features/keyFeatures.routes';
import cityCallsHomeHowItWorksRoutes from './modules/websites/city-calls/home-page/how-it-works/howItWorks.routes';
import cityCallsAboutPageRoutes from './modules/websites/city-calls/about-page/aboutPage.routes';
import registrationNumberRoutes from './modules/registrations/registrationNumber.routes';
import cityCallsSiteSettingsRoutes from './modules/websites/city-calls/site-settings/siteSettings.routes';
import adminEffectsRoutes from './modules/config/admin-effects/adminEffects.routes';
import cityCallsHomeLaunchSpotlightRoutes from './modules/websites/city-calls/home-page/launch-spotlight/launchSpotlight.routes';
import cityCallsNavbarRoutes from './modules/websites/city-calls/navbar/navbar.routes';
import cityCallsServicePageRoutes from './modules/websites/city-calls/pages/servicePage.routes';
import registrationsRoutes from './modules/registrations/registrations.routes';
import helpNowBookingsRoutes from './modules/websites/help-now/bookings/helpNowBookings.routes';
import helpNowHomeRoutes from './modules/websites/help-now/home-page/helpNowHome.routes';
import helpNowQuickBookingRoutes from './modules/websites/help-now/quick-bookings/helpNowQuickBooking.routes';
import helpNowServiceHeroRoutes from './modules/websites/help-now/service-heroes/helpNowServiceHero.routes';
import helpNowSeoRoutes from './modules/websites/help-now/seo/helpNowSeo.routes';
import higlowBookingsRoutes from './modules/websites/higlow/higlowBookings.routes';
import higlowContentRoutes from './modules/websites/higlow/content/higlowContent.routes';
import higlowSeoRoutes from './modules/websites/higlow/seo/higlowSeo.routes';
import higlowBlogsRoutes from './modules/websites/higlow/blogs/higlowBlogs.routes';
import cityCallsSeoRoutes from './modules/websites/city-calls/seo/seoMeta.routes';
import cityCallsBackgroundRoutes from './modules/websites/city-calls/backgrounds/pageBackground.routes';
import cityCallsParallaxRoutes from './modules/websites/city-calls/parallax/pageParallax.routes';
import cityCallsSitemapRoutes from './modules/websites/city-calls/sitemap/sitemap.routes';
import cityCallsSocialLinksRoutes from './modules/websites/city-calls/social-links/socialLinks.routes';
import cityCallsFooterRoutes from './modules/websites/city-calls/footer/footer.routes';
import cityCallsSeoFileRoutes from './modules/websites/city-calls/seo-files/seoFile.routes';

import connectionsRoutes from './modules/config/connections.routes';

export function createApp(): Application {
  const app = express();
  app.set('trust proxy', 1);

  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  }));
  app.use(
    cors({
      origin: corsOrigins,
      credentials: true,
    })
  );
  app.use('/api/v1/app-payments/webhook', express.raw({ type: 'application/json', limit: '256kb' }), gatewayWebhook);
  // Signed over the exact bytes, so these must stay unparsed (partner-notifications/deliveryReports.ts).
  app.use('/api/v1/webhooks/aisensy', express.raw({ type: 'application/json', limit: '256kb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);
  app.use('/api/v1', generalApiRateLimit);
  // Serves files saved by the local fallback upload adapter (lib/fileStorage.ts) —
  // unused when Cloudinary is enabled, since those URLs point at Cloudinary directly.
  app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

  app.get('/api/v1/health', (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: 'ok', data: { env: env.nodeEnv }, meta: null, errors: null });
  });

  // Menu Access: blocks changes behind menus a user wasn't given.
  app.use('/api/v1', menuAccessGuard);
  // Only a Super Admin deletes business records, whatever a role grants.
  app.use('/api/v1', superAdminDeleteGuard);
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1', usersRoutes);
  app.use('/api/v1', organizationRoutes);
  app.use('/api/v1', configRoutes);
  app.use('/api/v1', connectionsRoutes);
  app.use('/api/v1', employeesRoutes);
  app.use('/api/v1', vendorsRoutes);
  app.use('/api/v1', customersRoutes);
  // Before the profile routes: '/customer-profiles/:key' would swallow these.
  app.use('/api/v1', customerWorkspaceRoutes);
  app.use('/api/v1', customerProfilesRoutes);
  app.use('/api/v1', catalogRoutes);
  app.use('/api/v1', callsRoutes);
  app.use('/api/v1', leadsRoutes);
  app.use('/api/v1', serviceRequestsRoutes);
  app.use('/api/v1', filesRoutes);
  app.use('/api/v1', serviceVisitsRoutes);
  app.use('/api/v1', financeRoutes);
  app.use('/api/v1', documentRoutes);
  app.use('/api/v1', estimateRecoveryRoutes);
  app.use('/api/v1', gatewayRoutes);
  app.use('/api/v1', vendorFinanceRoutes);
  app.use('/api/v1', vendorAppRoutes);
  app.use('/api/v1', appReleasesRoutes);
  app.use('/api/v1', happyCallsRoutes);
  app.use('/api/v1', notificationsRoutes);
  app.use('/api/v1', campaignsRoutes);
  app.use('/api/v1', aiRoutes);
  app.use('/api/v1', reportsRoutes);
  app.use('/api/v1', dashboardRoutes);
  app.use('/api/v1', exportRoutes);
  app.use('/api/v1', importRoutes);
  app.use('/api/v1', auditRoutes);
  app.use('/api/v1', searchRoutes);
  app.use('/api/v1', geoRoutes);
  app.use('/api/v1', complaintsRoutes);
  app.use('/api/v1', appointmentSlotsRoutes);
  app.use('/api/v1', timeSlotsRoutes);
  app.use('/api/v1', dispatchRoutes);
  app.use('/api/v1', performanceRoutes);
  app.use('/api/v1', skillsRoutes);
  app.use('/api/v1', onboardingRoutes);
  app.use('/api/v1', payoutsRoutes);
  app.use('/api/v1', customerAppHomeBannerRoutes);
  app.use('/api/v1', customerAppSalonBannerRoutes);
  app.use('/api/v1', customerAppHelpNowBannerRoutes);
  app.use('/api/v1', customerAppStorefrontRoutes);
  app.use('/api/v1', setupRoutes);
  app.use('/api/v1', appContentRoutes);
  app.use('/api/v1', cityCallsHomeHeroRoutes);
  app.use('/api/v1', cityCallsHomeOffersRoutes);
  app.use('/api/v1', cityCallsHomeFeaturesRoutes);
  app.use('/api/v1', cityCallsHomeAboutRoutes);
  app.use('/api/v1', cityCallsHomePopularPackagesRoutes);
  app.use('/api/v1', cityCallsHomeOurServicesRoutes);
  app.use('/api/v1', cityCallsHomeCountersRoutes);
  app.use('/api/v1', serverAssetsRoutes);
  app.use('/api/v1', enquiriesRoutes);
  app.use('/api/v1', callEnquiryRoutes);
  app.use('/api/v1', cityCallsHomeTestimonialsRoutes);
  app.use('/api/v1', cityCallsBlogsRoutes);
  app.use('/api/v1', cityCallsLocationPagesRoutes);
  app.use('/api/v1', cityCallsSubLocationPagesRoutes);
  app.use('/api/v1', cityCallsCityCardsRoutes);
  app.use('/api/v1', cityCallsAllServicesRoutes);
  app.use('/api/v1', cityCallsHomeFaqRoutes);
  app.use('/api/v1', cityCallsHomeKeyFeaturesRoutes);
  app.use('/api/v1', cityCallsHomeHowItWorksRoutes);
  app.use('/api/v1', cityCallsAboutPageRoutes);
  app.use('/api/v1', registrationNumberRoutes);
  app.use('/api/v1', cityCallsSiteSettingsRoutes);
  app.use('/api/v1', adminEffectsRoutes);
  app.use('/api/v1', cityCallsHomeLaunchSpotlightRoutes);
  app.use('/api/v1', cityCallsNavbarRoutes);
  app.use('/api/v1', cityCallsServicePageRoutes);
  app.use('/api/v1', registrationsRoutes);
  app.use('/api/v1', helpNowBookingsRoutes);
  app.use('/api/v1', helpNowHomeRoutes);
  app.use('/api/v1', helpNowQuickBookingRoutes);
  app.use('/api/v1', helpNowServiceHeroRoutes);
  app.use('/api/v1', helpNowSeoRoutes);
  app.use('/api/v1', higlowBookingsRoutes);
  app.use('/api/v1', higlowContentRoutes);
  app.use('/api/v1', higlowSeoRoutes);
  app.use('/api/v1', higlowBlogsRoutes);
  app.use('/api/v1', cityCallsSeoRoutes);
  app.use('/api/v1', cityCallsBackgroundRoutes);
  app.use('/api/v1', cityCallsParallaxRoutes);
  app.use('/api/v1', cityCallsSitemapRoutes);
  app.use('/api/v1', cityCallsSocialLinksRoutes);
  app.use('/api/v1', cityCallsFooterRoutes);
  app.use('/api/v1', cityCallsSeoFileRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
