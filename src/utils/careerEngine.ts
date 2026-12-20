import { REGION_SUPPORT_META } from '../data/seedState';
import { evaluateEvidenceBasedJobMatch } from '../../server/jobMatcher';
import {
  CareerProfile,
  InterviewRubric,
  JobOpportunity,
  MarketRegion,
  StructuredJobRequirements,
} from '../types/jobbees';

export function formatRegionPrice(inrAmount: number, region: MarketRegion): string {
  if (inrAmount === 0) return region === 'IN' ? 'INR 0' : `${REGION_SUPPORT_META[region].currency} 0`;
  const meta = REGION_SUPPORT_META[region];
  const raw = inrAmount * meta.rateFromInr;
  if (region === 'IN') {
    return `INR ${inrAmount.toLocaleString('en-IN')}`;
  }
  const rounded = raw >= 100 ? Math.round(raw / 5) * 5 : Math.round(raw);
  return `${meta.currency} ${rounded.toLocaleString('en-US')}`;
}

/**
 * Computes transparent, evidence-based job alignment strictly from verified/extracted
 * resume records and structured job requirements.
 * Never fabricates fallback skills, years of experience, or arbitrary compatibility scores.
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

export function evaluateInterviewResponse(
  questionType: 'STAR Behavioral' | 'System & Technical',
  answer: string
): InterviewRubric {
  const words = answer.trim().split(/\s+/).filter(Boolean).length;
  const hasMetrics = /\d+%|\d+ms|\d+x|\d+m|\d+k|\d+\s*(users|transactions|engineers|days|weeks)/i.test(answer);
  const hasOwnership = /\b(i led|i designed|i architected|i isolated|i built|i resolved|my role)\b/i.test(answer);
  const hasOutcome = /\b(result|reduced|improved|stabilized|cut|prevented|delivered|zero)\b/i.test(answer);

  const clarity = Math.min(10, Math.max(4, words >= 45 ? 8 : 5) + (words <= 220 ? 1 : 0));
  const relevance = Math.min(10, 5 + (hasOwnership ? 2 : 0) + (hasMetrics ? 2 : 0));
  const completeness = Math.min(10, 4 + (hasOutcome ? 3 : 0) + (words >= 60 ? 2 : 0));

  const strengths: string[] = [];
  const improvements: string[] = [];

  if (hasOwnership) strengths.push('Strong first-person ownership rather than vague "we" phrasing.');
  else improvements.push('Clarify your personal technical contribution ("I designed / isolated") separate from the team.');

  if (hasMetrics) strengths.push('Anchored claims with concrete operational numbers or scale bounds.');
  else improvements.push('Add one verifiable baseline metric (e.g., latency, error rate, throughput, or cycle time).');

  if (hasOutcome) strengths.push('Articulated explicit outcome and preventive closure.');
  else improvements.push(
    questionType === 'STAR Behavioral'
      ? 'Close cleanly with the measurable Result and long-term process fix.'
      : 'Explicitly state trade-offs, failure modes, and observability thresholds.'
  );

  if (words < 40) {
    improvements.push('Expand context slightly (aim for ~70–140 spoken words for a 60–90 second answer).');
  }

  return {
    clarity,
    relevance,
    completeness,
    strengths: strengths.length ? strengths : ['Structured baseline response ready for iterative polish.'],
    improvements: improvements.length
      ? improvements
      : ['Well-calibrated response; consider practicing delivery pacing aloud.'],
  };
}
