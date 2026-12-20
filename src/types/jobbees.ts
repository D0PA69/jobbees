import {
  ConsentEventRecord,
  DelegationConsentStatus,
  JobApprovalStatus,
  SpecialistDelegationStatus,
} from '../../shared/consent';
import { UserRole } from '../../shared/rbac';
import {
  AlignmentClassification,
  EvidenceSufficiencyStatus,
  JobMatchReport,
  MatchedRequirementEvidence,
  MatchingDimensionResult,
  QualificationGapItem,
  StructuredJobRequirements,
} from '../../shared/matching';
import {
  AvailabilitySlotStatus,
  ConsultationSlotRecord,
  ConsultationStatus,
  NotificationOutboxRecord,
  PaymentOrderRecord,
  PaymentOrderStatus,
  ProviderIntegrationStatus,
  SpecialistSubmissionRecord,
  SpecialistSubmissionStatus,
  SpecialistTaskEventRecord,
  SpecialistTaskStatus,
  SupportTicketCategory,
  SupportTicketEventRecord,
  SupportTicketMessageRecord,
  SupportTicketPriority,
  SupportTicketStatus,
} from '../../shared/business';
import {
  ExtractionMethod,
  FieldProvenance,
  ResumeProcessingStatus,
  StructuredResumeData,
} from '../../shared/resume';

export type {
  AlignmentClassification,
  AvailabilitySlotStatus,
  ConsentEventRecord,
  ConsultationSlotRecord,
  ConsultationStatus,
  EvidenceSufficiencyStatus,
  ExtractionMethod,
  FieldProvenance,
  JobMatchReport,
  MatchedRequirementEvidence,
  MatchingDimensionResult,
  NotificationOutboxRecord,
  PaymentOrderRecord,
  PaymentOrderStatus,
  ProviderIntegrationStatus,
  QualificationGapItem,
  ResumeProcessingStatus,
  SpecialistSubmissionRecord,
  SpecialistSubmissionStatus,
  SpecialistTaskEventRecord,
  SpecialistTaskStatus,
  StructuredJobRequirements,
  StructuredResumeData,
  SupportTicketCategory,
  SupportTicketEventRecord,
  SupportTicketMessageRecord,
  SupportTicketPriority,
  SupportTicketStatus,
};

export type AppSurface = 'maison' | 'atelier' | 'specialist' | 'admin';

export type AtelierTab =
  | 'overview'
  | 'intelligence'
  | 'opportunities'
  | 'interview'
  | 'concierge';

export type MarketRegion = 'IN' | 'AE' | 'GB' | 'SG';

export type PlanId = 'free' | 'pro' | 'concierge-30' | 'concierge-60';

export type ApplicationStage =
  | 'Saved'
  | 'Preparing'
  | 'Delegated'
  | 'Applied'
  | 'Assessment'
  | 'Interview'
  | 'Offer'
  | 'Closed';

export interface UserAccount {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  region: MarketRegion;
  plan: PlanId;
  joinedAt: string;
}

export interface ExtractedFact {
  id: string;
  category: 'Experience' | 'Skill' | 'Education' | 'Achievement' | 'Project' | 'Certification';
  label: string;
  detail: string;
  source: 'confirmed' | 'extracted' | 'ai-suggestion' | 'legacy-unverified';
  verified: boolean;
  documentId?: string | null;
  pageNumber?: number | null;
  sourceSnippet?: string | null;
  method?: ExtractionMethod;
  confidenceNote?: string | null;
}

export interface SkillGap {
  id: string;
  skill: string;
  targetRole: string;
  status: 'Confirmed' | 'Partial Evidence' | 'Gap';
  recommendation: string;
}

export interface RoadmapMilestone {
  id: string;
  horizon: 'Days 1–30' | 'Days 31–90' | 'Months 4–6';
  title: string;
  focus: string;
  completed: boolean;
}

export interface LinkedInRecommendation {
  id: string;
  section: 'Headline' | 'About Narrative' | 'Experience Framing';
  currentCopy: string;
  recommendedCopy: string;
  rationale: string;
  applied: boolean;
}

export interface CareerProfile {
  fullName: string;
  headline: string;
  yearsExperience: number | null;
  currentLocation: string;
  preferredLocations: string[];
  targetRoles: string[];
  workArrangement: 'Hybrid' | 'Remote' | 'On-site' | 'Remote / Hybrid';
  compensationFloor: string;
  summary: string;
  activeResumeId: string | null;
  resumeFileName: string | null;
  resumeUploadedAt: string | null;
  resumeSizeLabel: string | null;
  resumeRawText: string;
  resumeStatus: ResumeProcessingStatus;
  resumeError: string | null;
  resumeWarnings: string[];
  ocrRequired: boolean;
  structuredResume: StructuredResumeData;
  extractedFacts: ExtractedFact[];
  skillGaps: SkillGap[];
  roadmap: RoadmapMilestone[];
  linkedinRecommendations: LinkedInRecommendation[];
}

export interface DocumentVersion {
  version: string;
  createdAt: string;
  note: string;
  approvedByCustomer: boolean;
  tailoredSummary: string;
  tailoredBullets: string[];
  coverLetter: string;
}

export interface SubmissionEvidence {
  submissionId?: string;
  revisionNumber?: number;
  portalReference: string;
  submittedAt: string;
  specialistName: string;
  channel: string;
  notes: string;
  attachmentName?: string;
  attachmentSha256?: string;
}

export interface JobOpportunity {
  id: string;
  title: string;
  company: string;
  location: string;
  arrangement: string;
  sourceUrl: string;
  description: string;
  fitBand: AlignmentClassification;
  fitScore: number | null;
  matchVersion?: string | null;
  matchConfigVersion?: string | null;
  matchCalculatedAt?: string | null;
  matchStale?: boolean;
  sourceResumeId?: string | null;
  matchReport?: JobMatchReport | null;
  matchedSkills: string[];
  missingEvidence: string[];
  uncertaintyNotes: string;
  status: ApplicationStage;
  delegatedToSpecialist: boolean;
  approvedByCustomer: boolean;
  jobApprovalStatus: JobApprovalStatus;
  approvedAt?: string | null;
  specialistDelegationConsent: DelegationConsentStatus;
  delegationConsentVersion?: string | null;
  delegationConsentAt?: string | null;
  consentWithdrawnAt?: string | null;
  specialistDelegationStatus: SpecialistDelegationStatus;
  activeResumeVersion: string;
  versions: DocumentVersion[];
  submissionEvidence: SubmissionEvidence | null;
  nextAction: string;
  updatedAt: string;
}

export interface SpecialistTask {
  id: string;
  jobId: string;
  assignedSpecialistId: string | null;
  clientName: string;
  roleTitle: string;
  company: string;
  taskType: 'Delegated Application' | 'Document QA Review' | 'Mock Interview Brief';
  slaWindow: string;
  specialistName: string;
  hoursLogged: number;
  revisionCount: number;
  maxRevisions: number;
  status: SpecialistTaskStatus;
  checklist: { id: string; label: string; done: boolean }[];
  consentVerified?: boolean;
  authorizationMode?: string;
  submissions?: SpecialistSubmissionRecord[];
  events?: SpecialistTaskEventRecord[];
  scopedDossier?: {
    activeResumeVersion: string;
    approvedByCustomer: boolean;
    jobApprovalStatus?: string;
    specialistDelegationConsent?: string;
    specialistDelegationStatus?: string;
    matchedSkills: string[];
    submissionEvidence: SubmissionEvidence | null;
  };
}

export interface InterviewRubric {
  clarity: number;
  relevance: number;
  completeness: number;
  strengths: string[];
  improvements: string[];
}

export interface InterviewSession {
  id: string;
  jobId: string;
  roleTitle: string;
  company: string;
  questionType: 'STAR Behavioral' | 'System & Technical';
  prompt: string;
  answerDraft: string;
  practicedSeconds: number;
  rubric: InterviewRubric | null;
}

export interface ConsultationBooking {
  id: string;
  serviceId?: string | null;
  slotId?: string | null;
  serviceName: string;
  specialistName: string;
  slotLabel: string;
  deliveryWindow: string;
  timezone?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  durationMinutes?: number;
  feeInr: number;
  currency?: string;
  feeMinor?: number;
  paymentOrderId?: string | null;
  cancellationReason?: string | null;
  notes?: string | null;
  status: ConsultationStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface ReminderItem {
  id: string;
  title: string;
  detail: string;
  dueLabel: string;
  category: 'Follow-up' | 'Approval' | 'Concierge' | 'Interview';
  read: boolean;
  done: boolean;
}

export interface SupportTicket {
  id: string;
  ticketCode?: string;
  regionLabel: string;
  category?: SupportTicketCategory;
  priority?: SupportTicketPriority;
  topic: string;
  message: string;
  slaNote: string;
  status: SupportTicketStatus;
  assignedToUserId?: string | null;
  resolutionNotes?: string | null;
  createdAt: string;
  updatedAt?: string;
  messages?: SupportTicketMessageRecord[];
  events?: SupportTicketEventRecord[];
}

export interface AdminUserSummary {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  region: MarketRegion;
  plan: PlanId;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CustomerWorkspaceData {
  profile: CareerProfile;
  jobs: JobOpportunity[];
  interviews: InterviewSession[];
  consultations: ConsultationBooking[];
  availableSlots?: ConsultationSlotRecord[];
  paymentOrders?: PaymentOrderRecord[];
  reminders: ReminderItem[];
  supportTickets: SupportTicket[];
  notifications?: NotificationOutboxRecord[];
  integrationStatus?: ProviderIntegrationStatus;
}
