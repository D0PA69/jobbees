import { DELEGATION_CONSENT_VERSION, DelegationConsentStatus, JobApprovalStatus } from '../../shared/consent';
import { ApiError } from './apiClient';

export interface DelegationAttemptParams {
  jobId: string;
  approvedByCustomer: boolean;
  jobApprovalStatus: JobApprovalStatus;
  specialistDelegationConsent: DelegationConsentStatus;
  delegationConsentChecked: boolean;
  idempotencyKey: string;
  submitDelegate: (
    jobId: string,
    payload: {
      delegationConsent: boolean;
      consentVersion: string;
      consentJobId: string;
      idempotencyKey: string;
    }
  ) => Promise<{ idempotentReplay?: boolean }>;
}

export interface DelegationAttemptOutcome {
  ok: boolean;
  apiCalled: boolean;
  errorMessage: string | null;
  successMessage: string | null;
}

/**
 * Pure frontend delegation submission gate used by OpportunitiesTab.
 * Ensures unapproved or unconsented requests are never transmitted,
 * and failed network calls never produce misleading success messages.
 */
export async function executeClientDelegationAttempt(
  params: DelegationAttemptParams
): Promise<DelegationAttemptOutcome> {
  if (!params.approvedByCustomer || params.jobApprovalStatus !== 'approved') {
    return {
      ok: false,
      apiCalled: false,
      errorMessage:
        'Customer packet approval is required before delegating. Review and check the packet approval box above first.',
      successMessage: null,
    };
  }

  if (params.specialistDelegationConsent === 'withdrawn') {
    return {
      ok: false,
      apiCalled: false,
      errorMessage:
        'Delegation consent was withdrawn for this job. Re-authorize consent below before delegating.',
      successMessage: null,
    };
  }

  if (!params.delegationConsentChecked) {
    return {
      ok: false,
      apiCalled: false,
      errorMessage:
        'Explicit delegation consent is required. Read the authorization scope and check the delegation consent box below.',
      successMessage: null,
    };
  }

  try {
    await params.submitDelegate(params.jobId, {
      delegationConsent: true,
      consentVersion: DELEGATION_CONSENT_VERSION,
      consentJobId: params.jobId,
      idempotencyKey: params.idempotencyKey,
    });
    return {
      ok: true,
      apiCalled: true,
      errorMessage: null,
      successMessage:
        'Application delegated to a Human Career Specialist with verified consent. Your independent packet approval status was preserved.',
    };
  } catch (err) {
    return {
      ok: false,
      apiCalled: true,
      errorMessage:
        err instanceof ApiError
          ? err.message
          : 'Unable to complete specialist delegation due to a network or server error. No task was created.',
      successMessage: null,
    };
  }
}
