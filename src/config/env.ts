import dotenv from 'dotenv';

dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

// Header image of the WhatsApp templates (the website's public/template.jpeg,
// CityCalls logo on black — JPG because WhatsApp doesn't take WebP).
const WHATSAPP_TEMPLATE_IMAGE = 'https://citycalls.in/template.jpeg';

export const env = {
  nodeEnv: required('NODE_ENV', 'development'),
  port: parseInt(required('PORT', '4000'), 10),
  mongodbUri: required('MONGODB_URI', 'mongodb://localhost:27017/citycalls'),
  jwtAccessSecret: required('JWT_ACCESS_SECRET', 'dev-access-secret-change-me'),
  jwtRefreshSecret: required('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-me'),
  jwtAccessExpiresIn: required('JWT_ACCESS_EXPIRES_IN', '15m'),
  jwtRefreshExpiresIn: required('JWT_REFRESH_EXPIRES_IN', '7d'),
  corsAllowedOrigins: required('CORS_ALLOWED_ORIGINS', 'http://localhost:3000,http://localhost:8080').split(','),
  redisUrl: process.env.REDIS_URL,
  cloudinary: {
    enabled: process.env.CLOUDINARY_ENABLED === 'true',
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  },
  smtp: {
    enabled: process.env.SMTP_ENABLED === 'true',
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : undefined,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    senderEmail: process.env.SMTP_SENDER_EMAIL,
  },
  aisensy: {
    enabled: process.env.AISENSY_ENABLED === 'true',
    apiKey: process.env.AISENSY_API_KEY,
    senderName: process.env.AISENSY_SENDER_NAME,
    source: process.env.AISENSY_SOURCE,
    loginOtpCampaign: process.env.AISENSY_LOGIN_OTP_CAMPAIGN,
    completionOtpCampaign: process.env.AISENSY_COMPLETION_OTP_CAMPAIGN,
    festivalCampaign: process.env.AISENSY_FESTIVAL_CAMPAIGN,
    independenceDayCampaign: process.env.AISENSY_INDEPENDENCE_DAY_CAMPAIGN,
    // Website Quick Book → "booking received" WhatsApp to the customer.
    quickBookingCampaign: process.env.AISENSY_QUICK_BOOKING_CAMPAIGN || 'CityCalls Booking Received',
    quickBookingMediaUrl: process.env.AISENSY_QUICK_BOOKING_MEDIA_URL || WHATSAPP_TEMPLATE_IMAGE,
    // Contact page "Send a Message" → "enquiry received" WhatsApp.
    contactEnquiryCampaign: process.env.AISENSY_CONTACT_ENQUIRY_CAMPAIGN || 'CItyCalls Contact Enquire',
    contactEnquiryMediaUrl: process.env.AISENSY_CONTACT_ENQUIRY_MEDIA_URL || WHATSAPP_TEMPLATE_IMAGE,
    // Service page booking form → "service request received" WhatsApp.
    serviceBookingCampaign: process.env.AISENSY_SERVICE_BOOKING_CAMPAIGN || 'CityCalls Services Received',
    serviceBookingMediaUrl: process.env.AISENSY_SERVICE_BOOKING_MEDIA_URL || WHATSAPP_TEMPLATE_IMAGE,
    // Messages to partners about their application. No default on purpose: a
    // message without a campaign is recorded as "not set up" and never sent.
    // A name saved in Notifications → Templates wins over these.
    partnerCampaigns: {
      PARTNER_APPLICATION_SUBMITTED: process.env.AISENSY_PARTNER_SUBMITTED_CAMPAIGN,
      PARTNER_APPLICATION_APPROVED: process.env.AISENSY_PARTNER_APPROVED_CAMPAIGN,
      PARTNER_APPLICATION_REJECTED: process.env.AISENSY_PARTNER_REJECTED_CAMPAIGN,
      PARTNER_DOCUMENTS_REQUIRED: process.env.AISENSY_PARTNER_DOCUMENTS_CAMPAIGN,
      PARTNER_ACCOUNT_ACTIVATED: process.env.AISENSY_PARTNER_ACTIVATED_CAMPAIGN,
    } as Record<string, string | undefined>,
    // Shared secret of the AiSensy webhook (sent, delivered, read). Without it
    // the webhook is closed.
    webhookSecret: process.env.AISENSY_WEBHOOK_SECRET,
  },
  ai: {
    enabled: process.env.AI_ENABLED === 'true',
    provider: process.env.AI_PROVIDER, // 'gemini' | 'openai'
    geminiApiKey: process.env.GEMINI_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
  },
  firebase: {
    // On whenever a key is set; FIREBASE_ENABLED=false turns it off on purpose.
    enabled: process.env.FIREBASE_ENABLED !== 'false',
    serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    // The project both apps are registered in (google-services.json). Falls
    // back to CityCalls' own project when the env doesn't say.
    projectId: process.env.FIREBASE_PROJECT_ID || 'citycalls',
  },
  // Encrypts secrets saved from the admin panel (lib/secretBox.ts). Falls back
  // to the JWT access secret, so nothing extra is needed in the env.
  secretsEncryptionKey: process.env.SECRETS_ENCRYPTION_KEY || process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me',
  // Help Now online payments. Online checkout is off until both are set.
  razorpay: {
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
  },
  // Company-wide UPI ID for money taken at the customer's home.
  collect: { upiId: process.env.COLLECT_UPI_ID },
  // One Super Admin who signs in with a username, created at start-up if it
  // doesn't exist yet (users/bootstrapAdmin.ts).
  bootstrapAdmin: {
    username: process.env.BOOTSTRAP_ADMIN_USERNAME,
    password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
    mobile: process.env.BOOTSTRAP_ADMIN_MOBILE,
    name: process.env.BOOTSTRAP_ADMIN_NAME,
  },
} as const;

// What cors()/socket.io actually allow. Outside production, any localhost port
// is accepted too — local dev servers (Next/Vite) hop to 3001, 3002, … when
// their default port is taken, and each hop otherwise shows up as a CORS error.
// The HiGlow salon website books through the public HiGlow API, so its
// domains are always allowed (no CORS_ALLOWED_ORIGINS change needed).
const HIGLOW_ORIGINS = ['https://higlow.in', 'https://www.higlow.in', 'https://salon.citycalls.in'];
const allowedOrigins = [...new Set([...env.corsAllowedOrigins, ...HIGLOW_ORIGINS])];
export const corsOrigins: (string | RegExp)[] =
  env.nodeEnv === 'production'
    ? allowedOrigins
    : [...allowedOrigins, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/];

if (env.nodeEnv === 'production') {
  const insecureDefaults = ['dev-access-secret-change-me', 'dev-refresh-secret-change-me'];
  if (insecureDefaults.includes(env.jwtAccessSecret) || insecureDefaults.includes(env.jwtRefreshSecret)) {
    throw new Error('Refusing to start in production with default JWT secrets. Set JWT_ACCESS_SECRET and JWT_REFRESH_SECRET.');
  }
}
