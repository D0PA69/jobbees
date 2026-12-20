export interface RuntimeConfigValidation {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  dbPath: string;
  appBaseUrl: string;
  cookieSecure: boolean;
  razorpayKeyId: string | null;
  razorpayKeySecret: string | null;
  razorpayWebhookSecret: string | null;
  paymentConfigured: boolean;
  webhookConfigured: boolean;
  resendApiKey: string | null;
  emailFrom: string | null;
  emailConfigured: boolean;
  warnings: string[];
  errors: string[];
}

export function readAndValidateRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): RuntimeConfigValidation {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const port = Number(env.PORT || 8787);
  const dbPath = env.JOBBEES_DB_PATH || './data/jobbees.sqlite';
  const appBaseUrl = env.JOBBEES_APP_BASE_URL || `http://127.0.0.1:${port}`;
  const cookieSecure = isProduction || env.COOKIE_SECURE === 'true';

  const razorpayKeyId = env.RAZORPAY_KEY_ID?.trim() || null;
  const razorpayKeySecret = env.RAZORPAY_KEY_SECRET?.trim() || null;
  const razorpayWebhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim() || null;
  const paymentConfigured = Boolean(razorpayKeyId && razorpayKeySecret);
  const webhookConfigured = Boolean(razorpayWebhookSecret);

  const resendApiKey = env.RESEND_API_KEY?.trim() || null;
  const emailFrom = env.JOBBEES_EMAIL_FROM?.trim() || null;
  const emailConfigured = Boolean(resendApiKey && emailFrom);

  const warnings: string[] = [];
  const errors: string[] = [];

  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    errors.push('PORT must be a valid TCP port (1-65535).');
  }
  if ((razorpayKeyId && !razorpayKeySecret) || (!razorpayKeyId && razorpayKeySecret)) {
    errors.push('Partial Razorpay credentials configured: both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are required.');
  }
  if (!paymentConfigured) {
    warnings.push(
      'RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET not set: live payment checkout will fail safely with 503 until configured.'
    );
  }
  if (!webhookConfigured) {
    warnings.push(
      'RAZORPAY_WEBHOOK_SECRET not set: incoming payment webhooks cannot verify signatures until configured.'
    );
  }
  if (!emailConfigured) {
    warnings.push(
      'RESEND_API_KEY / JOBBEES_EMAIL_FROM not set: notifications deliver to in-app inbox/outbox ledger without claiming email delivery.'
    );
  }
  if (isProduction && !cookieSecure) {
    warnings.push('COOKIE_SECURE should be enabled behind HTTPS in production.');
  }

  return {
    nodeEnv,
    isProduction,
    port,
    dbPath,
    appBaseUrl,
    cookieSecure,
    razorpayKeyId,
    razorpayKeySecret,
    razorpayWebhookSecret,
    paymentConfigured,
    webhookConfigured,
    resendApiKey,
    emailFrom,
    emailConfigured,
    warnings,
    errors,
  };
}
