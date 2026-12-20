import { evaluateEvidenceBasedJobMatch } from './jobMatcher';
import {
  CareerProfile,
  JobOpportunity,
  StructuredJobRequirements,
} from '../src/types/jobbees';

/**
 * Computes transparent, evidence-based job alignment strictly from verified/extracted
 * resume records and structured job requirements.
 */
export function analyzeJobFit(
  profile: CareerProfile,
  title: string,
  company: string,
  description: string,
  sourceUrl: string,
  location = 'Remote / Hybrid',
  options?: { requirementsOverride?: StructuredJobRequirements; calculatedAt?: string }
): JobOpportunity {
  const report = evaluateEvidenceBasedJobMatch(
    profile,
    {
      title,
      company,
      description,
      location,
      arrangement: profile.workArrangement,
    },
    {
      requirementsOverride: options?.requirementsOverride,
      calculatedAt: options?.calculatedAt,
    }
  );

  const matchedSkills = Array.from(
    new Set(
      report.matchedEvidence
        .filter(
          (m) =>
            (m.requirementType === 'required_skill' ||
              m.requirementType === 'preferred_skill' ||
              m.requirementType === 'education' ||
              m.requirementType === 'certification') &&
            (m.status === 'supported' || m.status === 'partial_evidence')
        )
        .map((m) =>
          m.status === 'partial_evidence'
            ? `${m.requirementLabel} (Partial evidence)`
            : m.requirementLabel
        )
    )
  );

  const missingEvidence = report.gaps.map((g) => g.message);

  const verifiedFacts = profile.extractedFacts.filter((f) => f.verified);
  const confirmedBullets = verifiedFacts
    .filter((f) => f.category === 'Experience' || f.category === 'Achievement' || f.category === 'Project')
    .map((f) => f.detail);

  const tailoredBullets =
    confirmedBullets.length > 0
      ? confirmedBullets
      : [
          'No confirmed experience entries selected yet. Upload and verify your resume facts in Profile & Resume first.',
        ];

  const experiencePhrase =
    typeof profile.yearsExperience === 'number' && profile.yearsExperience > 0
      ? ` With ${profile.yearsExperience} years of documented experience,`
      : '';

  const supportedSkillNames = report.matchedEvidence
    .filter((m) => m.status === 'supported')
    .map((m) => m.requirementLabel);

  const skillPhrase =
    supportedSkillNames.length > 0
      ? ` particularly aligned with ${supportedSkillNames.slice(0, 4).join(', ')}.`
      : ' focused strictly on verified qualifications recorded in the uploaded profile.';

  const coverLetter = `Dear ${company} Hiring Team,\n\nI am writing to express my interest in the ${title} position.${experiencePhrase}${skillPhrase}\n\n${tailoredBullets[0]}\n\nEvery claim in this draft comes strictly from customer-confirmed profile entries.\n\nWarm regards,\n${profile.fullName}`;

  const summaryPrefix = profile.headline ? `${profile.headline} — ` : '';
  const summaryFocus =
    supportedSkillNames.length > 0
      ? `aligned with verified evidence in ${supportedSkillNames.slice(0, 3).join(', ')}.`
      : report.fitScore === null
      ? 'awaiting sufficient job requirements or verified resume evidence before scoring.'
      : 'reviewed against extracted job requirements.';

  const nextAction =
    report.fitScore === null
      ? 'Provide structured requirements or verify resume evidence, then recalculate match.'
      : 'Inspect tailored draft accuracy, review match evidence, then approve or delegate.';

  return {
    id: `job-${Date.now()}`,
    title: title.trim() || 'Target Role',
    company: company.trim() || 'Prospective Employer',
    location,
    arrangement: profile.workArrangement,
    sourceUrl: sourceUrl.trim() || 'Customer-supplied job description',
    description: description.trim(),
    fitBand: report.fitBand,
    fitScore: report.fitScore,
    matchVersion: report.algorithmVersion,
    matchConfigVersion: report.configVersion,
    matchCalculatedAt: report.calculatedAt,
    matchStale: false,
    sourceResumeId: report.sourceResumeId,
    matchReport: report,
    matchedSkills,
    missingEvidence,
    uncertaintyNotes: `${report.summaryMessage} ${report.nonPredictionNotice}`,
    status: 'Preparing',
    delegatedToSpecialist: false,
    approvedByCustomer: false,
    jobApprovalStatus: 'pending',
    approvedAt: null,
    specialistDelegationConsent: 'not_granted',
    delegationConsentVersion: null,
    delegationConsentAt: null,
    consentWithdrawnAt: null,
    specialistDelegationStatus: 'not_delegated',
    activeResumeVersion: 'v1.0 · Tailored Draft',
    versions: [
      {
        version: 'v1.0 · Tailored Draft',
        createdAt: new Date().toISOString().slice(0, 10),
        note: `Tailored strictly from verified entries for ${company}`,
        approvedByCustomer: false,
        tailoredSummary: `${summaryPrefix}${summaryFocus}`,
        tailoredBullets,
        coverLetter,
      },
    ],
    submissionEvidence: null,
    nextAction,
    updatedAt: new Date().toISOString().slice(0, 10),
  };
}
