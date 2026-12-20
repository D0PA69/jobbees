import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { DELEGATION_CONSENT_VERSION } from '../../shared/consent';
import {
  canAccessAdminPanel,
  canAccessSpecialistDesk,
  ROUTES,
  UserRole,
} from '../../shared/rbac';
import { REGION_SUPPORT_META } from '../data/seedState';
import {
  AdminUserSummary,
  ApplicationStage,
  AppSurface,
  AtelierTab,
  AuditLogEntry,
  CareerProfile,
  ConsentEventRecord,
  ConsultationBooking,
  ConsultationSlotRecord,
  CustomerWorkspaceData,
  InterviewSession,
  JobOpportunity,
  MarketRegion,
  NotificationOutboxRecord,
  PaymentOrderRecord,
  PlanId,
  ProviderIntegrationStatus,
  ReminderItem,
  SpecialistSubmissionRecord,
  SpecialistTask,
  SpecialistTaskEventRecord,
  StructuredResumeData,
  SupportTicket,
  SupportTicketCategory,
  SupportTicketPriority,
  SupportTicketStatus,
  UserAccount,
} from '../types/jobbees';
import {
  apiDownloadBlob,
  ApiError,
  apiRequest,
  registerSessionExpiredHandler,
  setApiCsrfToken,
} from '../utils/apiClient';

interface JobbeesContextValue {
  // Authentication & Routing (Server-Verified Only)
  user: UserAccount | null;
  authenticated: boolean;
  authLoading: boolean;
  sessionExpiredNotice: boolean;
  dismissSessionExpired: () => void;
  currentPath: string;
  navigateTo: (path: string) => void;
  surface: AppSurface;
  setSurface: (surface: AppSurface) => void;
  atelierTab: AtelierTab;
  setAtelierTab: (tab: AtelierTab) => void;
  region: MarketRegion;
  setRegion: (region: MarketRegion) => void;
  announceStatus: (msg: string) => void;
  statusMessage: string;
  // Workspace data (Fetched exclusively from authenticated server endpoints)
  profile: CareerProfile | null;
  jobs: JobOpportunity[];
  interviews: InterviewSession[];
  consultations: ConsultationBooking[];
  availableSlots: ConsultationSlotRecord[];
  paymentOrders: PaymentOrderRecord[];
  reminders: ReminderItem[];
  supportTickets: SupportTicket[];
  notifications: NotificationOutboxRecord[];
  integrationStatus: ProviderIntegrationStatus | null;
  adminSupportTickets: SupportTicket[];
  specialistTasks: SpecialistTask[];
  specialistLoading: boolean;
  adminUsers: AdminUserSummary[];
  auditLogs: AuditLogEntry[];
  adminConsentEvents: ConsentEventRecord[];
  suspiciousJobs: Record<string, unknown>[];
  adminLoading: boolean;
  // Auth operations
  login: (payload: { email: string; password: string }) => Promise<void>;
  register: (payload: {
    fullName: string;
    email: string;
    password: string;
    region: MarketRegion;
  }) => Promise<void>;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
  // Customer mutations
  updateProfile: (patch: Partial<CareerProfile>) => Promise<void>;
  uploadResume: (file: File) => Promise<CareerProfile>;
  retryResumeExtraction: () => Promise<CareerProfile>;
  saveStructuredResume: (
    structured: StructuredResumeData,
    markVerified: boolean
  ) => Promise<CareerProfile>;
  downloadResumeFile: () => Promise<void>;
  deleteResume: () => Promise<void>;
  toggleFactVerified: (factId: string) => Promise<void>;
  updateFactDetail: (factId: string, detail: string) => Promise<void>;
  toggleMilestone: (milestoneId: string) => Promise<void>;
  applyLinkedInRec: (recId: string) => Promise<void>;
  addJobFromDescription: (payload: {
    title: string;
    company: string;
    location: string;
    sourceUrl: string;
    description: string;
  }) => Promise<string>;
  recalculateJobMatch: (jobId: string) => Promise<JobOpportunity>;
  updateJobRequirements: (
    jobId: string,
    payload: {
      requiredSkills: string[];
      preferredSkills: string[];
      minYearsExperience: number | null;
    }
  ) => Promise<JobOpportunity>;
  updateJobDescription: (
    jobId: string,
    payload: {
      title?: string;
      company?: string;
      location?: string;
      description: string;
    }
  ) => Promise<JobOpportunity>;
  updateJobStage: (jobId: string, status: ApplicationStage) => Promise<void>;
  approveJobVersion: (jobId: string, approved: boolean) => Promise<void>;
  saveCoverLetterDraft: (jobId: string, coverLetter: string, note: string) => Promise<void>;
  delegateJobToSpecialist: (
    jobId: string,
    payload: {
      delegationConsent: boolean;
      consentVersion: string;
      consentJobId: string;
      idempotencyKey: string;
    }
  ) => Promise<{ idempotentReplay?: boolean }>;
  withdrawDelegationConsent: (jobId: string, reason?: string) => Promise<void>;
  grantDelegationConsent: (jobId: string) => Promise<void>;
  fetchJobConsentHistory: (jobId: string) => Promise<ConsentEventRecord[]>;
  adminOverrideDelegation: (jobId: string, justification: string) => Promise<void>;
  addInterviewQuestion: (
    jobId: string,
    questionType: 'STAR Behavioral' | 'System & Technical'
  ) => Promise<void>;
  submitInterviewPractice: (sessionId: string, answerDraft: string, seconds: number) => Promise<void>;
  selectPlan: (planId: PlanId) => Promise<void>;
  initiatePlanPaymentOrder: (
    planId: PlanId,
    idempotencyKey?: string
  ) => Promise<{
    order: PaymentOrderRecord;
    checkout: {
      provider: 'razorpay';
      keyId: string | null;
      providerOrderId: string | null;
      amountMinor: number;
      currency: string;
      description?: string;
    } | null;
  }>;
  verifyPaymentCheckout: (payload: {
    orderId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) => Promise<PaymentOrderRecord>;
  cancelPaymentOrder: (orderId: string) => Promise<void>;
  fetchAvailabilitySlots: () => Promise<ConsultationSlotRecord[]>;
  bookConsultation: (payload: {
    serviceId: string;
    slotId: string;
    idempotencyKey?: string;
  }) => Promise<{ consultation: ConsultationBooking; payment?: Record<string, unknown> }>;
  cancelConsultationBooking: (bookingId: string, reason?: string) => Promise<void>;
  rescheduleConsultationBooking: (bookingId: string, newSlotId: string) => Promise<void>;
  createSpecialistAvailabilitySlot: (payload: {
    specialistName?: string;
    specialistTitle?: string;
    region: MarketRegion;
    timezone: string;
    startsAt: string;
    endsAt: string;
    slotLabel: string;
  }) => Promise<void>;
  updateConsultationStatusAsStaff: (
    bookingId: string,
    status: 'Confirmed' | 'Completed' | 'No-show' | 'Cancelled',
    notes?: string
  ) => Promise<void>;
  markReminderDone: (reminderId: string) => Promise<void>;
  markAllRemindersRead: () => Promise<void>;
  submitSupportTicket: (
    topic: string,
    message: string,
    region: MarketRegion,
    category?: SupportTicketCategory,
    priority?: SupportTicketPriority
  ) => Promise<SupportTicket>;
  replySupportTicket: (ticketId: string, body: string) => Promise<SupportTicket>;
  updateSupportTicketAsStaff: (
    ticketId: string,
    patch: { status?: SupportTicketStatus; assignedToUserId?: string | null; resolutionNotes?: string }
  ) => Promise<void>;
  refundPaymentAsAdmin: (orderId: string, reason: string, amountMinor?: number) => Promise<void>;
  fetchJobSubmissions: (
    jobId: string
  ) => Promise<{ submissions: SpecialistSubmissionRecord[]; events: SpecialistTaskEventRecord[] }>;
  reviewJobSubmission: (
    jobId: string,
    action: 'approve' | 'request_revision',
    reviewNotes?: string
  ) => Promise<void>;
  exportAccountJson: () => Promise<void>;
  // Specialist Desk operations (Server RBAC verified)
  loadSpecialistTasks: () => Promise<void>;
  toggleSpecialistChecklist: (taskId: string, itemId: string) => Promise<void>;
  completeSpecialistSubmission: (
    taskId: string,
    portalReference: string,
    notes: string,
    hoursToAdd: number,
    attachment?: { name: string; base64: string },
    idempotencyKey?: string
  ) => Promise<void>;
  // Administrator operations (Server RBAC verified)
  loadAdminData: () => Promise<void>;
  assignUserRole: (userId: string, role: UserRole) => Promise<void>;
  assignSpecialistTask: (taskId: string, specialistId: string) => Promise<void>;
}

const JobbeesContext = createContext<JobbeesContextValue | null>(null);

export function pathToSurface(pathname: string): AppSurface {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean.startsWith(ROUTES.SPECIALIST)) return 'specialist';
  if (clean.startsWith(ROUTES.ADMIN)) return 'admin';
  if (clean.startsWith(ROUTES.ATELIER)) return 'atelier';
  return 'maison';
}

function surfaceToPath(surface: AppSurface): string {
  if (surface === 'specialist') return ROUTES.SPECIALIST;
  if (surface === 'admin') return ROUTES.ADMIN;
  if (surface === 'atelier') return ROUTES.ATELIER;
  return ROUTES.HOME;
}

export function JobbeesProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [currentPath, setCurrentPath] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname || '/' : '/'
  );
  const [atelierTab, setAtelierTab] = useState<AtelierTab>('overview');
  const [publicRegion, setPublicRegion] = useState<MarketRegion>('IN');
  const [statusMessage, setStatusMessage] = useState('');

  const [profile, setProfile] = useState<CareerProfile | null>(null);
  const [jobs, setJobs] = useState<JobOpportunity[]>([]);
  const [interviews, setInterviews] = useState<InterviewSession[]>([]);
  const [consultations, setConsultations] = useState<ConsultationBooking[]>([]);
  const [availableSlots, setAvailableSlots] = useState<ConsultationSlotRecord[]>([]);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrderRecord[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
  const [notifications, setNotifications] = useState<NotificationOutboxRecord[]>([]);
  const [integrationStatus, setIntegrationStatus] = useState<ProviderIntegrationStatus | null>(null);
  const [adminSupportTickets, setAdminSupportTickets] = useState<SupportTicket[]>([]);

  const [specialistTasks, setSpecialistTasks] = useState<SpecialistTask[]>([]);
  const [specialistLoading, setSpecialistLoading] = useState(false);

  const [adminUsers, setAdminUsers] = useState<AdminUserSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [adminConsentEvents, setAdminConsentEvents] = useState<ConsentEventRecord[]>([]);
  const [suspiciousJobs, setSuspiciousJobs] = useState<Record<string, unknown>[]>([]);
  const [adminLoading, setAdminLoading] = useState(false);

  const surface = pathToSurface(currentPath);

  const clearProtectedState = useCallback(() => {
    setApiCsrfToken(null);
    setUser(null);
    setProfile(null);
    setJobs([]);
    setInterviews([]);
    setConsultations([]);
    setAvailableSlots([]);
    setPaymentOrders([]);
    setReminders([]);
    setSupportTickets([]);
    setNotifications([]);
    setIntegrationStatus(null);
    setAdminSupportTickets([]);
    setSpecialistTasks([]);
    setAdminUsers([]);
    setAuditLogs([]);
    setAdminConsentEvents([]);
    setSuspiciousJobs([]);
  }, []);

  const announceStatus = (msg: string) => {
    setStatusMessage('');
    window.setTimeout(() => setStatusMessage(msg), 30);
  };

  const navigateTo = useCallback((nextPath: string) => {
    if (typeof window !== 'undefined' && window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setCurrentPath(nextPath);
  }, []);

  const setSurface = useCallback(
    (nextSurface: AppSurface) => {
      navigateTo(surfaceToPath(nextSurface));
    },
    [navigateTo]
  );

  // Sync browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(window.location.pathname || '/');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Register global session-expired handler
  useEffect(() => {
    registerSessionExpiredHandler(() => {
      clearProtectedState();
      setSessionExpiredNotice(true);
      announceStatus('Your session expired. Please sign in again.');
    });
  }, [clearProtectedState]);

  const loadWorkspaceData = useCallback(async () => {
    const ws = await apiRequest<CustomerWorkspaceData>('/api/atelier/workspace');
    setProfile(ws.profile);
    setJobs(ws.jobs);
    setInterviews(ws.interviews);
    setConsultations(ws.consultations);
    setAvailableSlots(ws.availableSlots ?? []);
    setPaymentOrders(ws.paymentOrders ?? []);
    setReminders(ws.reminders);
    setSupportTickets(ws.supportTickets);
    setNotifications(ws.notifications ?? []);
    setIntegrationStatus(ws.integrationStatus ?? null);
  }, []);

  const loadSpecialistTasks = useCallback(async () => {
    setSpecialistLoading(true);
    try {
      const res = await apiRequest<{ tasks: SpecialistTask[] }>('/api/specialist/tasks');
      setSpecialistTasks(res.tasks);
    } catch {
      setSpecialistTasks([]);
    } finally {
      setSpecialistLoading(false);
    }
  }, []);

  const loadAdminData = useCallback(async () => {
    setAdminLoading(true);
    try {
      const [usersRes, logsRes, tasksRes, consentAuditRes, ticketsRes] = await Promise.all([
        apiRequest<{ users: AdminUserSummary[] }>('/api/admin/users'),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/admin/audit-logs'),
        apiRequest<{ tasks: SpecialistTask[] }>('/api/specialist/tasks'),
        apiRequest<{
          recentConsentEvents: ConsentEventRecord[];
          suspiciousJobs: Record<string, unknown>[];
        }>('/api/admin/consent-audit'),
        apiRequest<{ tickets: SupportTicket[] }>('/api/admin/support/tickets'),
      ]);
      setAdminUsers(usersRes.users);
      setAuditLogs(logsRes.logs);
      setSpecialistTasks(tasksRes.tasks);
      setAdminConsentEvents(consentAuditRes.recentConsentEvents);
      setSuspiciousJobs(consentAuditRes.suspiciousJobs);
      setAdminSupportTickets(ticketsRes.tickets);
    } catch {
      setAdminUsers([]);
      setAuditLogs([]);
      setAdminConsentEvents([]);
      setSuspiciousJobs([]);
      setAdminSupportTickets([]);
    } finally {
      setAdminLoading(false);
    }
  }, []);

  const refreshSession = useCallback(async () => {
    setAuthLoading(true);
    try {
      const me = await apiRequest<{
        authenticated: boolean;
        expired?: boolean;
        user: UserAccount | null;
        csrfToken: string | null;
      }>('/api/auth/session', {
        skipExpiredHook: true,
      });
      if (!me.authenticated || !me.user || !me.csrfToken) {
        if (me.expired) {
          setSessionExpiredNotice(true);
        }
        clearProtectedState();
        return;
      }
      setApiCsrfToken(me.csrfToken);
      setUser(me.user);
      setPublicRegion(me.user.region);
      setSessionExpiredNotice(false);
      await loadWorkspaceData();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SESSION_EXPIRED') {
        setSessionExpiredNotice(true);
      }
      clearProtectedState();
    } finally {
      setAuthLoading(false);
    }
  }, [clearProtectedState, loadWorkspaceData]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Fetch specialist/admin datasets ONLY when authenticated AND holding server-verified clearance
  useEffect(() => {
    if (!user) return;
    if (surface === 'specialist' && canAccessSpecialistDesk(user.role)) {
      void loadSpecialistTasks();
    } else if (surface === 'admin' && canAccessAdminPanel(user.role)) {
      void loadAdminData();
    }
  }, [surface, user, loadSpecialistTasks, loadAdminData]);

  const setRegion = (nextRegion: MarketRegion) => {
    setPublicRegion(nextRegion);
    if (user) {
      void apiRequest<{ user: UserAccount }>('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({ region: nextRegion }),
      }).then((res) => setUser(res.user));
    }
    announceStatus(`Regional perspective switched to ${REGION_SUPPORT_META[nextRegion].label}.`);
  };

  const login: JobbeesContextValue['login'] = async ({ email, password }) => {
    const res = await apiRequest<{ user: UserAccount; csrfToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      skipExpiredHook: true,
    });
    setApiCsrfToken(res.csrfToken);
    setUser(res.user);
    setPublicRegion(res.user.region);
    setSessionExpiredNotice(false);
    await loadWorkspaceData();

    if (canAccessSpecialistDesk(res.user.role) && surface === 'specialist') {
      await loadSpecialistTasks();
    } else if (canAccessAdminPanel(res.user.role) && surface === 'admin') {
      await loadAdminData();
    } else if (surface === 'maison' || currentPath === ROUTES.LOGIN) {
      navigateTo(canAccessSpecialistDesk(res.user.role) ? ROUTES.SPECIALIST : ROUTES.ATELIER);
    }
    announceStatus(`Signed in as ${res.user.fullName}.`);
  };

  const register: JobbeesContextValue['register'] = async ({
    fullName,
    email,
    password,
    region,
  }) => {
    const res = await apiRequest<{ user: UserAccount; csrfToken: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, password, region }),
      skipExpiredHook: true,
    });
    setApiCsrfToken(res.csrfToken);
    setUser(res.user);
    setPublicRegion(res.user.region);
    setSessionExpiredNotice(false);
    await loadWorkspaceData();
    setAtelierTab('intelligence');
    navigateTo(ROUTES.ATELIER);
    announceStatus(`Account created for ${res.user.fullName}. Welcome to your Career Atelier.`);
  };

  const signOut = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', skipExpiredHook: true });
    } catch {
      // Clear local session representation even if server session already expired
    }
    clearProtectedState();
    setSessionExpiredNotice(false);
    navigateTo(ROUTES.HOME);
    announceStatus('Signed out cleanly.');
  };

  const markLocalMatchesStale = useCallback(() => {
    setJobs((prev) =>
      prev.map((j) => ({
        ...j,
        matchStale: true,
        matchReport: j.matchReport ? { ...j.matchReport, stale: true } : j.matchReport,
      }))
    );
  }, []);

  const updateProfile = async (patch: Partial<CareerProfile>) => {
    const res = await apiRequest<{ profile: CareerProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    setProfile(res.profile);
    markLocalMatchesStale();
    announceStatus('Career profile saved.');
  };

  const uploadResume = async (file: File): Promise<CareerProfile> => {
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await apiRequest<{ profile: CareerProfile }>('/api/profile/resume', {
        method: 'POST',
        body: formData,
      });
      setProfile(res.profile);
      markLocalMatchesStale();
      announceStatus(`Processed ${file.name} (${res.profile.resumeStatus}).`);
      return res.profile;
    } catch (err) {
      await loadWorkspaceData();
      throw err;
    }
  };

  const retryResumeExtraction = async (): Promise<CareerProfile> => {
    try {
      const res = await apiRequest<{ profile: CareerProfile }>('/api/profile/resume/retry', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setProfile(res.profile);
      markLocalMatchesStale();
      announceStatus(`Retried resume extraction (${res.profile.resumeStatus}).`);
      return res.profile;
    } catch (err) {
      await loadWorkspaceData();
      throw err;
    }
  };

  const saveStructuredResume = async (
    structured: StructuredResumeData,
    markVerified: boolean
  ): Promise<CareerProfile> => {
    const res = await apiRequest<{ profile: CareerProfile }>('/api/profile/resume/structured', {
      method: 'PUT',
      body: JSON.stringify({ structured, markVerified }),
    });
    setProfile(res.profile);
    markLocalMatchesStale();
    announceStatus(
      markVerified ? 'Verified structured resume saved cleanly.' : 'Structured resume draft updated.'
    );
    return res.profile;
  };

  const downloadResumeFile = async () => {
    const { blob, fileName } = await apiDownloadBlob('/api/profile/resume/document');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const deleteResume = async () => {
    const res = await apiRequest<{ profile: CareerProfile }>('/api/profile/resume', {
      method: 'DELETE',
    });
    setProfile(res.profile);
    markLocalMatchesStale();
    announceStatus('Resume file removed from private vault.');
  };

  const toggleFactVerified = async (factId: string) => {
    const current = profile?.extractedFacts.find((f) => f.id === factId);
    const res = await apiRequest<{ extractedFacts: CareerProfile['extractedFacts'] }>(
      `/api/profile/facts/${encodeURIComponent(factId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ verified: !(current?.verified ?? false) }),
      }
    );
    setProfile((prev) => (prev ? { ...prev, extractedFacts: res.extractedFacts } : prev));
    markLocalMatchesStale();
    announceStatus('Updated fact verification status.');
  };

  const updateFactDetail = async (factId: string, detail: string) => {
    const res = await apiRequest<{ extractedFacts: CareerProfile['extractedFacts'] }>(
      `/api/profile/facts/${encodeURIComponent(factId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ detail }),
      }
    );
    setProfile((prev) => (prev ? { ...prev, extractedFacts: res.extractedFacts } : prev));
    markLocalMatchesStale();
    announceStatus('Saved edited career fact and marked confirmed.');
  };

  const toggleMilestone = async (milestoneId: string) => {
    const res = await apiRequest<{ roadmap: CareerProfile['roadmap'] }>(
      `/api/profile/milestones/${encodeURIComponent(milestoneId)}`,
      { method: 'PATCH', body: JSON.stringify({}) }
    );
    setProfile((prev) => (prev ? { ...prev, roadmap: res.roadmap } : prev));
  };

  const applyLinkedInRec = async (recId: string) => {
    const res = await apiRequest<{ linkedinRecommendations: CareerProfile['linkedinRecommendations'] }>(
      `/api/profile/linkedin/${encodeURIComponent(recId)}`,
      { method: 'PATCH', body: JSON.stringify({}) }
    );
    setProfile((prev) =>
      prev ? { ...prev, linkedinRecommendations: res.linkedinRecommendations } : prev
    );
    announceStatus('LinkedIn recommendation status updated.');
  };

  const addJobFromDescription: JobbeesContextValue['addJobFromDescription'] = async (payload) => {
    const res = await apiRequest<{ job: JobOpportunity }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    await loadWorkspaceData();
    announceStatus(`Analyzed ${payload.company} — ${payload.title}. Added to Opportunity Engine.`);
    return res.job.id;
  };

  const recalculateJobMatch: JobbeesContextValue['recalculateJobMatch'] = async (jobId) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/recalculate`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Recalculated evidence-based match against current verified resume.');
    return res.job;
  };

  const updateJobRequirements: JobbeesContextValue['updateJobRequirements'] = async (
    jobId,
    payload
  ) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/requirements`,
      { method: 'PUT', body: JSON.stringify(payload) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Updated job requirements and recalculated alignment score.');
    return res.job;
  };

  const updateJobDescription: JobbeesContextValue['updateJobDescription'] = async (
    jobId,
    payload
  ) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/description`,
      { method: 'PUT', body: JSON.stringify(payload) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Updated job description and recalculated evidence-based match.');
    return res.job;
  };

  const updateJobStage = async (jobId: string, status: ApplicationStage) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/stage`,
      { method: 'PATCH', body: JSON.stringify({ status }) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus(`Updated application stage to ${status}.`);
  };

  const approveJobVersion = async (jobId: string, approved: boolean) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/approve`,
      { method: 'PATCH', body: JSON.stringify({ approved }) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus(approved ? 'Document accuracy approved.' : 'Approval withdrawn for revision.');
  };

  const saveCoverLetterDraft = async (jobId: string, coverLetter: string, note: string) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/versions`,
      { method: 'POST', body: JSON.stringify({ coverLetter, note }) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Saved new draft version. Please review and approve packet before delegating.');
  };

  const delegateJobToSpecialist: JobbeesContextValue['delegateJobToSpecialist'] = async (
    jobId,
    payload
  ) => {
    const res = await apiRequest<{ job: JobOpportunity; idempotentReplay?: boolean }>(
      `/api/jobs/${encodeURIComponent(jobId)}/delegate`,
      {
        method: 'POST',
        headers: {
          'X-Idempotency-Key': payload.idempotencyKey,
        },
        body: JSON.stringify(payload),
      }
    );
    await loadWorkspaceData();
    if (user && canAccessSpecialistDesk(user.role)) {
      await loadSpecialistTasks();
    }
    announceStatus('Application delegated to Human Specialist queue with verified consent.');
    return { idempotentReplay: res.idempotentReplay };
  };

  const withdrawDelegationConsent = async (jobId: string, reason?: string) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/consent`,
      { method: 'POST', body: JSON.stringify({ action: 'withdraw', reason }) }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Delegation consent withdrawn; new specialist delegation requests are blocked.');
  };

  const grantDelegationConsent = async (jobId: string) => {
    const res = await apiRequest<{ job: JobOpportunity }>(
      `/api/jobs/${encodeURIComponent(jobId)}/consent`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'grant',
          delegationConsent: true,
          consentVersion: DELEGATION_CONSENT_VERSION,
          consentJobId: jobId,
        }),
      }
    );
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
    announceStatus('Delegation consent eligibility recorded for review.');
  };

  const fetchJobConsentHistory = useCallback(async (jobId: string) => {
    const res = await apiRequest<{ events: ConsentEventRecord[] }>(
      `/api/jobs/${encodeURIComponent(jobId)}/consent-history`
    );
    return res.events;
  }, []);

  const adminOverrideDelegation = async (jobId: string, justification: string) => {
    await apiRequest(`/api/admin/jobs/${encodeURIComponent(jobId)}/override-delegate`, {
      method: 'POST',
      body: JSON.stringify({ justification }),
    });
    await loadAdminData();
    announceStatus('Administrator delegation override recorded cleanly in audit log.');
  };

  const addInterviewQuestion = async (
    jobId: string,
    questionType: 'STAR Behavioral' | 'System & Technical'
  ) => {
    const res = await apiRequest<{ session: InterviewSession }>('/api/interviews', {
      method: 'POST',
      body: JSON.stringify({ jobId, questionType }),
    });
    setInterviews((prev) => [res.session, ...prev]);
    announceStatus('Generated role-calibrated practice prompt.');
  };

  const submitInterviewPractice = async (
    sessionId: string,
    answerDraft: string,
    seconds: number
  ) => {
    const res = await apiRequest<{ session: InterviewSession }>(
      `/api/interviews/${encodeURIComponent(sessionId)}/practice`,
      { method: 'POST', body: JSON.stringify({ answerDraft, seconds }) }
    );
    setInterviews((prev) => prev.map((s) => (s.id === sessionId ? res.session : s)));
    announceStatus('Structured coaching feedback generated.');
  };

  const selectPlan = async (planId: PlanId) => {
    const res = await apiRequest<{ plan: PlanId }>('/api/billing/plan', {
      method: 'POST',
      body: JSON.stringify({ planId }),
    });
    setUser((prev) => (prev ? { ...prev, plan: res.plan } : prev));
    announceStatus(`Subscription updated to ${planId}.`);
  };

  const initiatePlanPaymentOrder: JobbeesContextValue['initiatePlanPaymentOrder'] = async (
    planId,
    idempotencyKey
  ) => {
    const key = idempotencyKey || crypto.randomUUID();
    const res = await apiRequest<{
      order: PaymentOrderRecord;
      checkout: {
        provider: 'razorpay';
        keyId: string | null;
        providerOrderId: string | null;
        amountMinor: number;
        currency: string;
        description?: string;
      } | null;
    }>('/api/payments/orders', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify({ planId }),
    });
    await loadWorkspaceData();
    return res;
  };

  const verifyPaymentCheckout: JobbeesContextValue['verifyPaymentCheckout'] = async (payload) => {
    const res = await apiRequest<{ order: PaymentOrderRecord }>('/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    await refreshSession();
    announceStatus(`Payment verified (${res.order.purposeLabel}).`);
    return res.order;
  };

  const cancelPaymentOrder: JobbeesContextValue['cancelPaymentOrder'] = async (orderId) => {
    await apiRequest(`/api/payments/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await loadWorkspaceData();
    announceStatus('Cancelled pending payment order.');
  };

  const fetchAvailabilitySlots: JobbeesContextValue['fetchAvailabilitySlots'] = useCallback(async () => {
    const res = await apiRequest<{ slots: ConsultationSlotRecord[] }>('/api/consultations/availability');
    setAvailableSlots(res.slots);
    return res.slots;
  }, []);

  const bookConsultation: JobbeesContextValue['bookConsultation'] = async (payload) => {
    const res = await apiRequest<{
      consultation: ConsultationBooking;
      payment?: Record<string, unknown>;
    }>('/api/consultations', {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'X-Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify({ serviceId: payload.serviceId, slotId: payload.slotId }),
    });
    await loadWorkspaceData();
    announceStatus(`Booked ${res.consultation.serviceName} (${res.consultation.status}).`);
    return res;
  };

  const cancelConsultationBooking: JobbeesContextValue['cancelConsultationBooking'] = async (
    bookingId,
    reason
  ) => {
    await apiRequest(`/api/consultations/${encodeURIComponent(bookingId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    await loadWorkspaceData();
    announceStatus('Consultation cancelled and slot released.');
  };

  const rescheduleConsultationBooking: JobbeesContextValue['rescheduleConsultationBooking'] = async (
    bookingId,
    newSlotId
  ) => {
    await apiRequest(`/api/consultations/${encodeURIComponent(bookingId)}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ newSlotId }),
    });
    await loadWorkspaceData();
    announceStatus('Consultation rescheduled to new time slot.');
  };

  const createSpecialistAvailabilitySlot: JobbeesContextValue['createSpecialistAvailabilitySlot'] =
    async (payload) => {
      await apiRequest('/api/specialist/availability', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await fetchAvailabilitySlots();
      announceStatus('Published open specialist availability slot.');
    };

  const updateConsultationStatusAsStaff: JobbeesContextValue['updateConsultationStatusAsStaff'] =
    async (bookingId, status, notes) => {
      await apiRequest(`/api/specialist/consultations/${encodeURIComponent(bookingId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, notes }),
      });
      await loadWorkspaceData();
      announceStatus(`Consultation updated to ${status}.`);
    };

  const markReminderDone = async (reminderId: string) => {
    const res = await apiRequest<{ id: string; done: boolean; read: boolean }>(
      `/api/reminders/${encodeURIComponent(reminderId)}`,
      { method: 'PATCH', body: JSON.stringify({}) }
    );
    setReminders((prev) =>
      prev.map((r) => (r.id === reminderId ? { ...r, done: res.done, read: res.read } : r))
    );
  };

  const markAllRemindersRead = async () => {
    await apiRequest('/api/reminders/read-all', { method: 'POST', body: JSON.stringify({}) });
    setReminders((prev) => prev.map((r) => ({ ...r, read: true })));
  };

  const submitSupportTicket: JobbeesContextValue['submitSupportTicket'] = async (
    topic,
    message,
    targetRegion,
    category = 'general',
    priority = 'normal'
  ) => {
    const res = await apiRequest<{ ticket: SupportTicket }>('/api/support/tickets', {
      method: 'POST',
      body: JSON.stringify({ topic, message, region: targetRegion, category, priority }),
    });
    setSupportTickets((prev) => [res.ticket, ...prev]);
    announceStatus(`Support inquiry ${res.ticket.ticketCode || ''} created cleanly.`);
    return res.ticket;
  };

  const replySupportTicket: JobbeesContextValue['replySupportTicket'] = async (ticketId, body) => {
    const res = await apiRequest<{ ticket: SupportTicket }>(
      `/api/support/tickets/${encodeURIComponent(ticketId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      }
    );
    setSupportTickets((prev) => prev.map((t) => (t.id === ticketId ? res.ticket : t)));
    setAdminSupportTickets((prev) => prev.map((t) => (t.id === ticketId ? res.ticket : t)));
    announceStatus('Posted reply to support thread.');
    return res.ticket;
  };

  const updateSupportTicketAsStaff: JobbeesContextValue['updateSupportTicketAsStaff'] = async (
    ticketId,
    patch
  ) => {
    await apiRequest(`/api/admin/support/tickets/${encodeURIComponent(ticketId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadAdminData();
    announceStatus('Updated support ticket status in queue.');
  };

  const refundPaymentAsAdmin: JobbeesContextValue['refundPaymentAsAdmin'] = async (
    orderId,
    reason,
    amountMinor
  ) => {
    await apiRequest(`/api/admin/payments/${encodeURIComponent(orderId)}/refund`, {
      method: 'POST',
      body: JSON.stringify({ reason, amountMinor }),
    });
    await loadWorkspaceData();
    announceStatus('Issued refund through payment gateway.');
  };

  const fetchJobSubmissions: JobbeesContextValue['fetchJobSubmissions'] = useCallback(async (jobId) => {
    return await apiRequest<{
      submissions: SpecialistSubmissionRecord[];
      events: SpecialistTaskEventRecord[];
    }>(`/api/jobs/${encodeURIComponent(jobId)}/submissions`);
  }, []);

  const reviewJobSubmission: JobbeesContextValue['reviewJobSubmission'] = async (
    jobId,
    action,
    reviewNotes
  ) => {
    await apiRequest(`/api/jobs/${encodeURIComponent(jobId)}/submission/review`, {
      method: 'POST',
      body: JSON.stringify({ action, reviewNotes }),
    });
    await loadWorkspaceData();
    if (user && canAccessSpecialistDesk(user.role)) {
      await loadSpecialistTasks();
    }
    announceStatus(
      action === 'approve'
        ? 'Confirmed completed specialist delivery.'
        : 'Requested specialist revision.'
    );
  };

  const exportAccountJson = async () => {
    const data = await apiRequest<Record<string, unknown>>('/api/account/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `jobbees-export-${(user?.fullName || 'dossier').toLowerCase().replace(/\s+/g, '-')}.json`;
    link.click();
    URL.revokeObjectURL(url);
    announceStatus('Exported career archive JSON.');
  };

  const toggleSpecialistChecklist = async (taskId: string, itemId: string) => {
    const res = await apiRequest<{ status: SpecialistTask['status']; checklist: SpecialistTask['checklist'] }>(
      `/api/specialist/tasks/${encodeURIComponent(taskId)}/checklist`,
      { method: 'PATCH', body: JSON.stringify({ itemId }) }
    );
    setSpecialistTasks((prev) =>
      prev.map((t) =>
        t.id === taskId ? { ...t, status: res.status, checklist: res.checklist } : t
      )
    );
  };

  const completeSpecialistSubmission: JobbeesContextValue['completeSpecialistSubmission'] = async (
    taskId,
    portalReference,
    notes,
    hoursToAdd,
    attachment,
    idempotencyKey
  ) => {
    const key = idempotencyKey || crypto.randomUUID();
    await apiRequest(`/api/specialist/tasks/${encodeURIComponent(taskId)}/submit`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': key },
      body: JSON.stringify({
        portalReference,
        notes,
        hoursToAdd,
        ...(attachment
          ? { attachmentName: attachment.name, attachmentBase64: attachment.base64 }
          : {}),
      }),
    });
    await loadSpecialistTasks();
    await loadWorkspaceData();
    announceStatus('Submission logged persistently and synced to client tracker.');
  };

  const assignUserRole = async (userId: string, role: UserRole) => {
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    await loadAdminData();
    announceStatus(`Updated user role to ${role}.`);
  };

  const assignSpecialistTask = async (taskId: string, specialistId: string) => {
    await apiRequest(`/api/admin/tasks/${encodeURIComponent(taskId)}/assign`, {
      method: 'PATCH',
      body: JSON.stringify({ specialistId }),
    });
    await loadAdminData();
    announceStatus('Assigned specialist task.');
  };

  return (
    <JobbeesContext.Provider
      value={{
        user,
        authenticated: Boolean(user),
        authLoading,
        sessionExpiredNotice,
        dismissSessionExpired: () => setSessionExpiredNotice(false),
        currentPath,
        navigateTo,
        surface,
        setSurface,
        atelierTab,
        setAtelierTab,
        region: user?.region ?? publicRegion,
        setRegion,
        announceStatus,
        statusMessage,
        profile,
        jobs,
        interviews,
        consultations,
        availableSlots,
        paymentOrders,
        reminders,
        supportTickets,
        notifications,
        integrationStatus,
        adminSupportTickets,
        specialistTasks,
        specialistLoading,
        adminUsers,
        auditLogs,
        adminConsentEvents,
        suspiciousJobs,
        adminLoading,
        login,
        register,
        signOut,
        refreshSession,
        updateProfile,
        uploadResume,
        retryResumeExtraction,
        saveStructuredResume,
        downloadResumeFile,
        deleteResume,
        toggleFactVerified,
        updateFactDetail,
        toggleMilestone,
        applyLinkedInRec,
        addJobFromDescription,
        recalculateJobMatch,
        updateJobRequirements,
        updateJobDescription,
        updateJobStage,
        approveJobVersion,
        saveCoverLetterDraft,
        delegateJobToSpecialist,
        withdrawDelegationConsent,
        grantDelegationConsent,
        fetchJobConsentHistory,
        adminOverrideDelegation,
        addInterviewQuestion,
        submitInterviewPractice,
        selectPlan,
        initiatePlanPaymentOrder,
        verifyPaymentCheckout,
        cancelPaymentOrder,
        fetchAvailabilitySlots,
        bookConsultation,
        cancelConsultationBooking,
        rescheduleConsultationBooking,
        createSpecialistAvailabilitySlot,
        updateConsultationStatusAsStaff,
        markReminderDone,
        markAllRemindersRead,
        submitSupportTicket,
        replySupportTicket,
        updateSupportTicketAsStaff,
        refundPaymentAsAdmin,
        fetchJobSubmissions,
        reviewJobSubmission,
        exportAccountJson,
        loadSpecialistTasks,
        toggleSpecialistChecklist,
        completeSpecialistSubmission,
        loadAdminData,
        assignUserRole,
        assignSpecialistTask,
      }}
    >
      {children}
    </JobbeesContext.Provider>
  );
}

export function useJobbees() {
  const ctx = useContext(JobbeesContext);
  if (!ctx) throw new Error('useJobbees must be used inside JobbeesProvider');
  return ctx;
}
