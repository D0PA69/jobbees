export type MarketRegionCode = 'IN' | 'AE' | 'GB' | 'SG';
export type SubscriptionPlanId = 'free' | 'pro' | 'concierge-30' | 'concierge-60';

export type PaymentOrderStatus =
  | 'created'
  | 'pending'
  | 'processing'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'partially_refunded';

export type PaymentPurposeType = 'plan_subscription' | 'consultation_booking';

export type ConsultationStatus =
  | 'Requested'
  | 'Pending Payment'
  | 'Confirmed'
  | 'Payment Failed'
  | 'Rescheduled'
  | 'Cancelled'
  | 'Completed'
  | 'No-show';

export type AvailabilitySlotStatus = 'available' | 'reserved' | 'booked' | 'blocked';

export type SupportTicketCategory =
  | 'general'
  | 'billing'
  | 'consultation'
  | 'delegation'
  | 'resume'
  | 'technical';

export type SupportTicketPriority = 'low' | 'normal' | 'high' | 'urgent';

export type SupportTicketStatus =
  | 'Open'
  | 'Assigned'
  | 'In Progress'
  | 'Waiting for Customer'
  | 'Resolved'
  | 'Closed'
  | 'Submitted'; // Preserved only for unmigrated historical rows

export type SpecialistTaskStatus =
  | 'Assigned'
  | 'In Progress'
  | 'Submitted'
  | 'Under Review'
  | 'Revision Requested'
  | 'Approved'
  | 'Completed'
  | 'Rejected'
  | 'Queued' // Legacy alias kept readable
  | 'In Review'; // Legacy alias kept readable

export type SpecialistSubmissionStatus =
  | 'Submitted'
  | 'Under Review'
  | 'Revision Requested'
  | 'Approved'
  | 'Completed'
  | 'Rejected';

export type NotificationDeliveryStatus =
  | 'queued'
  | 'delivered_in_app'
  | 'awaiting_provider_config'
  | 'sent'
  | 'failed';

export interface ServerPlanCatalogItem {
  id: SubscriptionPlanId;
  name: string;
  baseInr: number;
  includedConsultations: number;
}

export const SERVER_PLAN_CATALOG: Record<SubscriptionPlanId, ServerPlanCatalogItem> = {
  free: {
    id: 'free',
    name: 'Foundation Dossier',
    baseInr: 0,
    includedConsultations: 0,
  },
  pro: {
    id: 'pro',
    name: 'Pro Intelligence',
    baseInr: 799,
    includedConsultations: 0,
  },
  'concierge-30': {
    id: 'concierge-30',
    name: '30-Day Guided Concierge',
    baseInr: 7999,
    includedConsultations: 1,
  },
  'concierge-60': {
    id: 'concierge-60',
    name: '60-Day Executive Sprint',
    baseInr: 14999,
    includedConsultations: 2,
  },
};

export interface ServerConsultationServiceItem {
  id: string;
  name: string;
  baseInr: number;
  durationMinutes: number;
  turnaround: string;
  defaultSpecialistName: string;
}

export const SERVER_CONSULTATION_SERVICES: Record<string, ServerConsultationServiceItem> = {
  'svc-resume': {
    id: 'svc-resume',
    name: 'Expert Resume & LinkedIn Calibration',
    baseInr: 1499,
    durationMinutes: 45,
    turnaround: '48 business hours · 1 revision round',
    defaultSpecialistName: 'Meera Krishnan',
  },
  'svc-mock': {
    id: 'svc-mock',
    name: '1:1 Human Mock Interview & Debrief',
    baseInr: 1999,
    durationMinutes: 60,
    turnaround: '60 min live session + written rubric',
    defaultSpecialistName: 'Rohan Deshmukh',
  },
  'svc-strategy': {
    id: 'svc-strategy',
    name: 'Career Transition Strategy Session',
    baseInr: 1799,
    durationMinutes: 45,
    turnaround: '45 min consultation + 90-day roadmap',
    defaultSpecialistName: 'Ananya Sen',
  },
  'svc-offer': {
    id: 'svc-offer',
    name: 'Offer Evaluation & Negotiation Brief',
    baseInr: 2499,
    durationMinutes: 45,
    turnaround: '24 business hours · Written brief',
    defaultSpecialistName: 'Vikram Nair',
  },
};

export const SERVER_CURRENCY_RATES: Record<
  MarketRegionCode,
  { currency: 'INR' | 'AED' | 'GBP' | 'SGD'; rateFromInr: number; timezone: string }
> = {
  IN: { currency: 'INR', rateFromInr: 1, timezone: 'Asia/Kolkata' },
  AE: { currency: 'AED', rateFromInr: 0.044, timezone: 'Asia/Dubai' },
  GB: { currency: 'GBP', rateFromInr: 0.0094, timezone: 'Europe/London' },
  SG: { currency: 'SGD', rateFromInr: 0.016, timezone: 'Asia/Singapore' },
};

/**
 * Computes deterministic, server-authoritative minor currency units (e.g. paise / pence / cents)
 * from base INR prices so browser payloads can never lower or alter billed amounts.
 */
export function calculateServerRegionAmount(
  baseInr: number,
  region: MarketRegionCode
): { currency: 'INR' | 'AED' | 'GBP' | 'SGD'; amountMinor: number; amountMajor: number } {
  const cfg = SERVER_CURRENCY_RATES[region] ?? SERVER_CURRENCY_RATES.IN;
  if (baseInr <= 0) {
    return { currency: cfg.currency, amountMinor: 0, amountMajor: 0 };
  }
  if (cfg.currency === 'INR') {
    return { currency: 'INR', amountMajor: baseInr, amountMinor: baseInr * 100 };
  }
  const raw = baseInr * cfg.rateFromInr;
  const roundedMajor = raw >= 100 ? Math.round(raw / 5) * 5 : Math.max(1, Math.round(raw));
  return {
    currency: cfg.currency,
    amountMajor: roundedMajor,
    amountMinor: roundedMajor * 100,
  };
}

export interface PaymentOrderRecord {
  id: string;
  purposeType: PaymentPurposeType;
  purposeRefId: string;
  purposeLabel: string;
  amountMinor: number;
  currency: string;
  feeInrEquivalent: number;
  provider: 'razorpay';
  providerOrderId: string | null;
  providerPaymentId: string | null;
  status: PaymentOrderStatus;
  refundedAmountMinor: number;
  methodSummary: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
}

export interface ConsultationSlotRecord {
  id: string;
  specialistUserId: string | null;
  specialistName: string;
  specialistTitle: string;
  region: MarketRegionCode;
  timezone: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  slotLabel: string;
  status: AvailabilitySlotStatus;
}

export interface SupportTicketMessageRecord {
  id: string;
  ticketId: string;
  authorUserId: string | null;
  authorName: string;
  authorRole: string;
  body: string;
  isInternal: boolean;
  createdAt: string;
}

export interface SupportTicketEventRecord {
  id: string;
  ticketId: string;
  actorUserId: string | null;
  actorRole: string;
  eventType: string;
  previousStatus: string | null;
  nextStatus: string;
  note: string | null;
  createdAt: string;
}

export interface SpecialistSubmissionRecord {
  id: string;
  taskId: string;
  jobId: string;
  specialistUserId: string;
  specialistName: string;
  revisionNumber: number;
  portalReference: string;
  channel: string;
  submittedContent: string;
  notes: string;
  attachmentName: string | null;
  attachmentSha256: string | null;
  attachmentBytes: number | null;
  status: SpecialistSubmissionStatus;
  hoursLogged: number;
  reviewNotes: string | null;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SpecialistTaskEventRecord {
  id: string;
  taskId: string;
  submissionId: string | null;
  actorUserId: string;
  actorRole: string;
  eventType: string;
  previousStatus: string | null;
  nextStatus: string;
  note: string | null;
  createdAt: string;
}

export interface NotificationOutboxRecord {
  id: string;
  eventType: string;
  channel: 'in_app' | 'email';
  subject: string;
  status: NotificationDeliveryStatus;
  attempts: number;
  lastError: string | null;
  providerMessageId: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface ProviderIntegrationStatus {
  paymentProvider: 'razorpay';
  paymentConfigured: boolean;
  webhookConfigured: boolean;
  emailProvider: 'resend' | 'none';
  emailConfigured: boolean;
  appBaseUrl: string;
}
