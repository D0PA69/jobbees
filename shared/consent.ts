export type JobApprovalStatus = 'pending' | 'approved' | 'rejected';

export type DelegationConsentStatus = 'not_granted' | 'granted' | 'withdrawn';

export type SpecialistDelegationStatus =
  | 'not_delegated'
  | 'delegated'
  | 'blocked_by_withdrawal'
  | 'admin_override'
  | 'legacy_unverified';

export const DELEGATION_CONSENT_VERSION = '2026-02';

export const DELEGATION_CONSENT_STATEMENT =
  'I explicitly authorize jobbees to assign a verified human Career Specialist to review, tailor within confirmed career facts, and submit this specific application package using my approved dossier without storing employer portal passwords.';

export interface ConsentEventRecord {
  id: string;
  jobId: string;
  ownerUserId: string;
  actorUserId: string;
  actorRole: string;
  eventType: string;
  consentType: string;
  consentStatus: string;
  consentVersion: string | null;
  delegationRequestId: string | null;
  specialistTaskId: string | null;
  result: string;
  justification: string | null;
  createdAt: string;
}

export interface DelegationConsentValidationResult {
  valid: boolean;
  reasonCode?: string;
  message?: string;
  consentVersion?: string;
}

/**
 * Strictly validates an explicit customer delegation consent submission.
 * Never accepts truthy strings, numbers, null, undefined, or mismatched job IDs.
 */
export function validateExplicitDelegationConsent(
  body: Record<string, unknown> | null,
  expectedJobId: string
): DelegationConsentValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      valid: false,
      reasonCode: 'DELEGATION_CONSENT_REQUIRED',
      message: 'Explicit delegation consent payload is required.',
    };
  }

  if (body.delegationConsent !== true) {
    return {
      valid: false,
      reasonCode: 'DELEGATION_CONSENT_REQUIRED',
      message:
        'Explicit delegation consent (delegationConsent: true) is required before a human specialist can be assigned.',
    };
  }

  if (
    typeof body.consentVersion !== 'string' ||
    body.consentVersion.trim() !== DELEGATION_CONSENT_VERSION
  ) {
    return {
      valid: false,
      reasonCode: 'INVALID_CONSENT_VERSION',
      message: `Current delegation consent version (${DELEGATION_CONSENT_VERSION}) must be explicitly acknowledged.`,
    };
  }

  if ('consentJobId' in body && body.consentJobId !== expectedJobId) {
    return {
      valid: false,
      reasonCode: 'CONSENT_JOB_MISMATCH',
      message: 'Delegation consent does not match the target job identifier.',
    };
  }

  return {
    valid: true,
    consentVersion: DELEGATION_CONSENT_VERSION,
  };
}
