import { MarketRegion, PlanId } from '../types/jobbees';

export interface PricingTier {
  id: PlanId;
  code: string;
  name: string;
  cadence: string;
  baseInr: number;
  priceRangeLabel: string;
  humanIncluded: boolean;
  revisionLimit: string;
  deliverySla: string;
  summary: string;
  boundaries: string[];
}

export const PRICING_TIERS: PricingTier[] = [
  {
    id: 'free',
    code: '01',
    name: 'Foundation Dossier',
    cadence: 'Permanent',
    baseInr: 0,
    priceRangeLabel: 'Free Entry',
    humanIncluded: false,
    revisionLimit: 'Self-directed edits',
    deliverySla: 'Instant software access',
    summary:
      'Structure your confirmed career record, extract resume data cleanly, and track up to 15 active opportunities.',
    boundaries: [
      'Structured career profile & resume extraction',
      'Confirmed-fact vs AI-suggestion verification',
      'Manual job link capture & application tracker',
      'Private encrypted storage & full data export/deletion',
    ],
  },
  {
    id: 'pro',
    code: '02',
    name: 'Pro Intelligence',
    cadence: 'per month',
    baseInr: 799,
    priceRangeLabel: 'Pilot band: INR 499–999',
    humanIncluded: false,
    revisionLimit: 'Unlimited AI draft iterations',
    deliverySla: 'Cancel anytime · No lock-in',
    summary:
      'Full AI Career Intelligence, role-specific tailoring, explainable job-fit scoring, STAR rehearsal studio, and reminder cadence.',
    boundaries: [
      'Explainable Job-Fit Engine & Skill-Gap Matrix',
      'Role-specific resume tailoring & cover-letter versions',
      'LinkedIn profile alignment & 180-day career roadmap',
      'Role-Calibrated STAR Rubric Studio & Progress Analytics',
    ],
  },
  {
    id: 'concierge-30',
    code: '03',
    name: '30-Day Guided Concierge',
    cadence: '30-day sprint',
    baseInr: 7999,
    priceRangeLabel: 'Pilot band: INR 4,999–9,999',
    humanIncluded: true,
    revisionLimit: 'Up to 12 delegated dossiers · 2 revisions/doc',
    deliverySla: '48-hour specialist submission SLA',
    summary:
      'You select or approve curated roles; your dedicated career specialist tailors every packet, applies without storing passwords, and logs proof.',
    boundaries: [
      'Dedicated human career specialist desk',
      'Up to 12 delegated, customer-approved applications',
      'One 45-min strategy & resume calibration review',
      'Verifiable submission receipts & weekly digest',
    ],
  },
  {
    id: 'concierge-60',
    code: '04',
    name: '60-Day Executive Sprint',
    cadence: '60-day tenure',
    baseInr: 14999,
    priceRangeLabel: 'Pilot band: INR 9,999–19,999',
    humanIncluded: true,
    revisionLimit: 'Up to 25 delegated dossiers · Priority QA',
    deliverySla: '24-hour specialist desk SLA',
    summary:
      'Comprehensive multi-market search stewardship spanning tailored dossiers, delegated execution, human mock interviews, and offer evaluation.',
    boundaries: [
      'Up to 25 delegated submissions across India & Global hubs',
      'Two 1:1 human mock interviews with written feedback',
      'LinkedIn positioning overhaul & weekly progress review',
      'Structured offer & compensation negotiation counsel',
    ],
  },
];

export const ALA_CARTE_SERVICES = [
  {
    id: 'svc-resume',
    name: 'Expert Resume & LinkedIn Calibration',
    priceInr: 1499,
    band: 'INR 999–1,999',
    turnaround: '48 business hours · 1 revision round',
    specialist: 'Senior Engineering Specialist Desk · Assigned On Booking',
    scope:
      'Line-by-line engineering/product narrative audit, confirmed metric alignment, and headline/About rewrite.',
  },
  {
    id: 'svc-mock',
    name: '1:1 Human Mock Interview & Debrief',
    priceInr: 1999,
    band: 'INR 999–2,499',
    turnaround: '60 min live session + written rubric',
    specialist: 'Staff Engineering Interview Panel · Assigned On Booking',
    scope:
      'Role-calibrated architecture & behavioral simulation with documented rubric scoring and next-step drills.',
  },
  {
    id: 'svc-strategy',
    name: 'Career Transition Strategy Session',
    priceInr: 1799,
    band: 'INR 1,499–2,499',
    turnaround: '45 min consultation + 90-day roadmap',
    specialist: 'Senior Product & Engineering Strategy Desk · Assigned On Booking',
    scope:
      'Role-family positioning across Bengaluru, Remote, UAE, UK, or Singapore markets with realistic timeline milestones.',
  },
  {
    id: 'svc-offer',
    name: 'Offer Evaluation & Negotiation Brief',
    priceInr: 2499,
    band: 'INR 1,999–2,999',
    turnaround: '24 business hours · Written brief',
    specialist: 'Compensation & Offer Review Desk · Assigned On Booking',
    scope:
      'Equity, ESOP liquidity, variable split, and counter-offer framing anchored strictly to your priorities.',
  },
];

export const REGION_SUPPORT_META: Record<
  MarketRegion,
  {
    label: string;
    city: string;
    currency: string;
    rateFromInr: number;
    timezone: string;
    sla: string;
    complianceNote: string;
  }
> = {
  IN: {
    label: 'India (Primary Phase 1)',
    city: 'Bengaluru · Mumbai · NCR',
    currency: 'INR',
    rateFromInr: 1,
    timezone: 'IST (UTC+05:30) · Mon–Sat 09:00–20:00',
    sla: 'Under 4 business hours',
    complianceNote: 'Razorpay UPI / Card billing · DPDP-aligned private storage.',
  },
  AE: {
    label: 'United Arab Emirates (Phase 2)',
    city: 'Dubai · Abu Dhabi',
    currency: 'AED',
    rateFromInr: 0.044,
    timezone: 'GST (UTC+04:00) · Sun–Thu 09:00–18:00',
    sla: 'Under 6 business hours',
    complianceNote: 'Cross-border advisory scope; local tax & terms published prior to checkout.',
  },
  GB: {
    label: 'United Kingdom (Phase 2)',
    city: 'London · Remote UK',
    currency: 'GBP',
    rateFromInr: 0.0094,
    timezone: 'GMT/BST · Mon–Fri 09:00–18:00',
    sla: 'Same business day',
    complianceNote: 'UK GDPR data export & right-to-erasure controls active.',
  },
  SG: {
    label: 'Singapore (Phase 2)',
    city: 'Singapore · APAC Remote',
    currency: 'SGD',
    rateFromInr: 0.016,
    timezone: 'SGT (UTC+08:00) · Mon–Fri 09:00–18:00',
    sla: 'Same business day',
    complianceNote: 'PDPA-aligned file retention & scoped specialist access.',
  },
};

// Static, non-authenticated editorial illustrations strictly for the public landing preview tabs
export const PUBLIC_SHOWCASE_PREVIEW = {
  facts: [
    {
      id: 'ex-1',
      label: 'Core Settlement Service · Production SLA',
      detail: 'Led Go settlement service processing 4.2M daily transactions; reduced p99 latency 420ms to 118ms.',
      verified: true,
    },
    {
      id: 'ex-2',
      label: 'Event Streaming & Idempotency',
      detail: 'Architected Kafka webhook pipeline handling 18k events/sec with zero duplicate payout regressions.',
      verified: true,
    },
    {
      id: 'ex-3',
      label: 'AI Suggestion: Cross-Team RFC Leadership',
      detail: 'Mentoring 5 engineers suggests governance scope—confirm RFC authorship before including.',
      verified: false,
    },
  ],
  samplePacket: {
    company: 'Fintech Tier-1 Role',
    version: 'v2.1 · Payments Emphasis',
    summary:
      'Backend & Payments Systems Engineer with 6+ years building high-throughput Go ledgers and Kafka idempotency pipelines.',
    bullets: [
      'Reduced p99 settlement latency from 420ms to 118ms across 4.2M daily transactions using Go worker pools and PostgreSQL partitioning.',
      'Architected Kafka idempotent webhook delivery processing 18,000 events/sec with zero duplicate payout regressions.',
    ],
  },
  sampleRoles: [
    { id: 'sr-1', company: 'Sample Fintech Employer', title: 'Staff Backend Engineer — Core Settlement', fitScore: 91, version: 'v2.1 (Illustrative)', status: 'Interview' },
    { id: 'sr-2', company: 'Sample API Platform', title: 'Principal Platform Engineer — API Mesh', fitScore: 84, version: 'v1.4 (Illustrative)', status: 'Delegated' },
    { id: 'sr-3', company: 'Sample Cloud Treasury', title: 'Lead Infrastructure Engineer — Cloud Treasury', fitScore: 86, version: 'v1.2 (Illustrative)', status: 'Applied' },
  ],
  sampleInterview: {
    company: 'Staff Backend Loop',
    prompt:
      'Describe a high-severity latency or consistency incident in a production ledger you owned. How did you isolate the root cause and prevent recurrence?',
    rubric: { clarity: 9, relevance: 9, completeness: 8 },
  },
};
