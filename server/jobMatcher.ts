import {
  AlignmentThresholdsConfig,
  classifyAlignmentScore,
  DEFAULT_ALIGNMENT_THRESHOLDS,
  DEFAULT_MATCHING_WEIGHTS,
  findExactSkillAliasInText,
  JobMatchReport,
  MATCHING_ALGORITHM_VERSION,
  MATCHING_CONFIG_VERSION,
  MatchedRequirementEvidence,
  MatchingDimensionResult,
  MatchingWeightsConfig,
  normalizeSkillTerm,
  QualificationGapItem,
  SKILL_TAXONOMY,
  StructuredJobRequirements,
} from '../shared/matching';
import { flattenCategorizedSkills } from '../shared/resume';
import { CareerProfile } from '../src/types/jobbees';
import { extractJobRequirements } from './jobRequirementExtractor';

interface CandidateSkillEvidence {
  canonicalId: string;
  canonicalName: string;
  sourceSection: string;
  sourcePage: number | null;
  sourceExcerpt: string | null;
  verificationState: 'customer_verified' | 'directly_extracted';
  fromEmploymentOrSkills: boolean;
  fromProjectOnly: boolean;
}

interface CandidateEvidenceInventory {
  hasUsableResumeEvidence: boolean;
  unusableReason: string | null;
  skillsByCanonical: Map<string, CandidateSkillEvidence>;
  documentedYearsExperience: number | null;
  employmentTextBlocks: Array<{
    text: string;
    sourcePage: number | null;
    verificationState: 'customer_verified' | 'directly_extracted';
  }>;
  educationItems: Array<{
    degreeText: string;
    details: string;
    sourcePage: number | null;
    verificationState: 'customer_verified' | 'directly_extracted';
  }>;
  certificationItems: Array<{
    name: string;
    sourcePage: number | null;
    verificationState: 'customer_verified' | 'directly_extracted';
  }>;
}

function estimateEmploymentDurationYears(
  employment: CareerProfile['structuredResume']['employment']
): number | null {
  let totalMonths = 0;
  let counted = 0;
  const currentYear = new Date().getFullYear();

  for (const emp of employment) {
    if (!emp.startDate) continue;
    const startYearMatch = emp.startDate.match(/\b(19|20)\d{2}\b/);
    if (!startYearMatch) continue;
    const startYear = Number.parseInt(startYearMatch[0], 10);

    let endYear = currentYear;
    if (emp.endDate && !/present|current|now/i.test(emp.endDate)) {
      const endMatch = emp.endDate.match(/\b(19|20)\d{2}\b/);
      if (!endMatch) continue;
      endYear = Number.parseInt(endMatch[0], 10);
    }

    if (endYear >= startYear && endYear - startYear <= 45) {
      totalMonths += Math.max(6, (endYear - startYear) * 12);
      counted += 1;
    }
  }

  if (counted === 0) return null;
  return Number((totalMonths / 12).toFixed(1));
}

function registerSkillEvidence(
  map: Map<string, CandidateSkillEvidence>,
  rawSkill: string,
  meta: Omit<CandidateSkillEvidence, 'canonicalId' | 'canonicalName'>
): void {
  const norm = normalizeSkillTerm(rawSkill);
  const existing = map.get(norm.canonicalId);
  if (!existing) {
    map.set(norm.canonicalId, {
      canonicalId: norm.canonicalId,
      canonicalName: norm.canonicalName,
      ...meta,
    });
    return;
  }

  // Upgrade provenance if stronger source (Customer Verified / Employment > Project-only) is encountered
  if (meta.verificationState === 'customer_verified' && existing.verificationState !== 'customer_verified') {
    existing.verificationState = 'customer_verified';
  }
  if (meta.fromEmploymentOrSkills) {
    existing.fromEmploymentOrSkills = true;
    existing.fromProjectOnly = false;
    existing.sourceSection = meta.sourceSection;
    if (meta.sourceExcerpt) existing.sourceExcerpt = meta.sourceExcerpt;
    if (meta.sourcePage !== null) existing.sourcePage = meta.sourcePage;
  }
}

function scanTaxonomySkillsFromText(
  text: string,
  map: Map<string, CandidateSkillEvidence>,
  meta: Omit<CandidateSkillEvidence, 'canonicalId' | 'canonicalName'>
): void {
  for (const entry of SKILL_TAXONOMY) {
    const aliasHit = findExactSkillAliasInText(text, entry);
    if (aliasHit) {
      registerSkillEvidence(map, entry.canonicalName, meta);
    }
  }
}

/**
 * Collects job-relevant qualifications strictly from genuine persisted resume/profile records.
 * Explicitly ignores all protected/irrelevant personal attributes (name, gender, age, email, phone, location).
 * Quarantines unverified AI suggestions and legacy contaminated placeholders.
 */
export function collectCandidateEvidence(profile: CareerProfile): CandidateEvidenceInventory {
  const skillsByCanonical = new Map<string, CandidateSkillEvidence>();
  const employmentTextBlocks: CandidateEvidenceInventory['employmentTextBlocks'] = [];
  const educationItems: CandidateEvidenceInventory['educationItems'] = [];
  const certificationItems: CandidateEvidenceInventory['certificationItems'] = [];

  if (profile.resumeStatus === 'failed') {
    return {
      hasUsableResumeEvidence: false,
      unusableReason:
        'Resume parsing failed; matching cannot proceed until a valid readable resume or confirmed details exist.',
      skillsByCanonical,
      documentedYearsExperience: null,
      employmentTextBlocks,
      educationItems,
      certificationItems,
    };
  }

  if (profile.resumeStatus === 'ocr_required') {
    return {
      hasUsableResumeEvidence: false,
      unusableReason:
        'Uploaded resume requires OCR and contains no verified text; upload a text-based PDF or save verified manual details.',
      skillsByCanonical,
      documentedYearsExperience: null,
      employmentTextBlocks,
      educationItems,
      certificationItems,
    };
  }

  const confirmedFacts = profile.extractedFacts.filter(
    (f) => f.verified && f.source === 'confirmed'
  );
  const directExtractedFacts = profile.extractedFacts.filter(
    (f) => f.source === 'extracted'
  );
  const onlyLegacyFacts =
    profile.extractedFacts.length > 0 &&
    confirmedFacts.length === 0 &&
    directExtractedFacts.length === 0 &&
    profile.extractedFacts.every((f) => f.source === 'legacy-unverified');

  if (onlyLegacyFacts && !profile.activeResumeId) {
    return {
      hasUsableResumeEvidence: false,
      unusableReason:
        'Historical resume record predates verified extraction and contains unverified placeholder text. Re-upload or verify entries first.',
      skillsByCanonical,
      documentedYearsExperience: null,
      employmentTextBlocks,
      educationItems,
      certificationItems,
    };
  }

  const hasValidStructuredResume =
    Boolean(profile.structuredResume) &&
    (profile.resumeStatus === 'customer_verified' ||
      profile.resumeStatus === 'awaiting_customer_review' ||
      profile.resumeStatus === 'completed' ||
      profile.resumeStatus === 'completed_with_warnings');

  if (hasValidStructuredResume) {
    const sr = profile.structuredResume;
    const baseState: 'customer_verified' | 'directly_extracted' =
      profile.resumeStatus === 'customer_verified' ? 'customer_verified' : 'directly_extracted';

    // 1. Skills explicitly listed in Resume Skills sections
    for (const sk of flattenCategorizedSkills(sr.skills)) {
      const prov = sr.provenance.find(
        (p) => p.field === `skills.${sk}` || p.valuePreview.toLowerCase() === sk.toLowerCase()
      );
      registerSkillEvidence(skillsByCanonical, sk, {
        sourceSection: 'Technical Skills Section',
        sourcePage: prov?.pageNumber ?? null,
        sourceExcerpt: prov?.sourceSnippet ?? sk,
        verificationState: baseState,
        fromEmploymentOrSkills: true,
        fromProjectOnly: false,
      });
    }

    // 2. Employment History (grants full professional evidence; never merged with academic projects)
    for (const emp of sr.employment) {
      const vState: 'customer_verified' | 'directly_extracted' =
        emp.verified || emp.customerEdited || baseState === 'customer_verified'
          ? 'customer_verified'
          : 'directly_extracted';
      const combinedEmp = [
        emp.title,
        emp.employer,
        emp.description,
        ...emp.responsibilities,
        ...emp.achievements,
        ...emp.technologies,
      ]
        .filter(Boolean)
        .join(' · ');

      if (combinedEmp) {
        employmentTextBlocks.push({
          text: combinedEmp,
          sourcePage: emp.sourcePage,
          verificationState: vState,
        });
        scanTaxonomySkillsFromText(combinedEmp, skillsByCanonical, {
          sourceSection: `Employment (${[emp.title, emp.employer].filter(Boolean).join(' at ') || 'Work History'})`,
          sourcePage: emp.sourcePage,
          sourceExcerpt: emp.sourceSnippet || combinedEmp.slice(0, 180),
          verificationState: vState,
          fromEmploymentOrSkills: true,
          fromProjectOnly: false,
        });
      }
    }

    // 3. Projects (Explicitly marked Project-only, NEVER professional employment!)
    for (const proj of sr.projects) {
      const vState: 'customer_verified' | 'directly_extracted' =
        proj.verified || proj.customerEdited || baseState === 'customer_verified'
          ? 'customer_verified'
          : 'directly_extracted';
      const combinedProj = [proj.name, proj.description, ...proj.technologies, ...proj.responsibilities]
        .filter(Boolean)
        .join(' · ');
      if (combinedProj) {
        scanTaxonomySkillsFromText(combinedProj, skillsByCanonical, {
          sourceSection: `Project (${proj.name || 'Listed Project'})`,
          sourcePage: proj.sourcePage,
          sourceExcerpt: proj.sourceSnippet || combinedProj.slice(0, 180),
          verificationState: vState,
          fromEmploymentOrSkills: false,
          fromProjectOnly: true,
        });
      }
    }

    // 4. Education & Certifications
    for (const edu of sr.education) {
      const vState: 'customer_verified' | 'directly_extracted' =
        edu.verified || edu.customerEdited || baseState === 'customer_verified'
          ? 'customer_verified'
          : 'directly_extracted';
      educationItems.push({
        degreeText: [edu.degree, edu.fieldOfStudy, edu.institution].filter(Boolean).join(' '),
        details: edu.details || [edu.degree, edu.institution, edu.graduationYear].filter(Boolean).join(', '),
        sourcePage: edu.sourcePage,
        verificationState: vState,
      });
    }

    for (const cert of sr.certifications) {
      if (cert.name) {
        certificationItems.push({
          name: [cert.name, cert.issuer].filter(Boolean).join(' · '),
          sourcePage: cert.sourcePage,
          verificationState: cert.verified || cert.customerEdited ? 'customer_verified' : baseState,
        });
      }
    }
  }

  // 5. Also incorporate explicitly confirmed/extracted facts from profile.extractedFacts
  for (const fact of [...confirmedFacts, ...directExtractedFacts]) {
    const vState: 'customer_verified' | 'directly_extracted' =
      fact.verified && fact.source === 'confirmed' ? 'customer_verified' : 'directly_extracted';
    if (fact.category === 'Skill') {
      for (const token of fact.detail.split(/[,|•;/]/).map((s) => s.trim()).filter(Boolean)) {
        registerSkillEvidence(skillsByCanonical, token, {
          sourceSection: 'Confirmed Profile Skills',
          sourcePage: fact.pageNumber ?? null,
          sourceExcerpt: fact.sourceSnippet || fact.detail.slice(0, 180),
          verificationState: vState,
          fromEmploymentOrSkills: true,
          fromProjectOnly: false,
        });
      }
    } else if (fact.category === 'Experience' || fact.category === 'Achievement') {
      employmentTextBlocks.push({
        text: fact.detail,
        sourcePage: fact.pageNumber ?? null,
        verificationState: vState,
      });
      scanTaxonomySkillsFromText(fact.detail, skillsByCanonical, {
        sourceSection: fact.label,
        sourcePage: fact.pageNumber ?? null,
        sourceExcerpt: fact.sourceSnippet || fact.detail.slice(0, 180),
        verificationState: vState,
        fromEmploymentOrSkills: true,
        fromProjectOnly: false,
      });
    } else if (fact.category === 'Project') {
      scanTaxonomySkillsFromText(fact.detail, skillsByCanonical, {
        sourceSection: fact.label,
        sourcePage: fact.pageNumber ?? null,
        sourceExcerpt: fact.sourceSnippet || fact.detail.slice(0, 180),
        verificationState: vState,
        fromEmploymentOrSkills: false,
        fromProjectOnly: true,
      });
    } else if (fact.category === 'Education') {
      educationItems.push({
        degreeText: fact.detail,
        details: fact.detail,
        sourcePage: fact.pageNumber ?? null,
        verificationState: vState,
      });
    } else if (fact.category === 'Certification') {
      certificationItems.push({
        name: fact.detail,
        sourcePage: fact.pageNumber ?? null,
        verificationState: vState,
      });
    }
  }

  // Confirmed user summary can support explicit technical keywords ONLY if no fabrication occurred
  if (profile.summary.trim() && (confirmedFacts.length > 0 || hasValidStructuredResume)) {
    scanTaxonomySkillsFromText(profile.summary, skillsByCanonical, {
      sourceSection: 'Customer Career Summary',
      sourcePage: null,
      sourceExcerpt: profile.summary.trim().slice(0, 180),
      verificationState: 'customer_verified',
      fromEmploymentOrSkills: true,
      fromProjectOnly: false,
    });
  }

  // Documented experience duration ONLY from explicit profile field, stated totalYearsIdentified, or real employment date ranges
  const derivedRangeYears = estimateEmploymentDurationYears(
    profile.structuredResume?.employment ?? []
  );
  const documentedYearsExperience =
    typeof profile.yearsExperience === 'number' && Number.isFinite(profile.yearsExperience)
      ? profile.yearsExperience
      : typeof profile.structuredResume?.totalYearsIdentified === 'number'
      ? profile.structuredResume.totalYearsIdentified
      : derivedRangeYears;

  const hasAnyEvidence =
    skillsByCanonical.size > 0 ||
    employmentTextBlocks.length > 0 ||
    educationItems.length > 0 ||
    certificationItems.length > 0;

  if (!hasAnyEvidence) {
    return {
      hasUsableResumeEvidence: false,
      unusableReason:
        'Resume and profile contain insufficient documented skills, experience, or qualifications to calculate a match.',
      skillsByCanonical,
      documentedYearsExperience,
      employmentTextBlocks,
      educationItems,
      certificationItems,
    };
  }

  return {
    hasUsableResumeEvidence: true,
    unusableReason: null,
    skillsByCanonical,
    documentedYearsExperience,
    employmentTextBlocks,
    educationItems,
    certificationItems,
  };
}

export interface EvaluateMatchOptions {
  weights?: MatchingWeightsConfig;
  thresholds?: AlignmentThresholdsConfig;
  requirementsOverride?: StructuredJobRequirements;
  calculatedAt?: string;
}

export function evaluateEvidenceBasedJobMatch(
  profile: CareerProfile,
  jobInput: {
    title: string;
    company: string;
    description: string;
    location?: string;
    arrangement?: string;
  },
  options: EvaluateMatchOptions = {}
): JobMatchReport {
  const weights = options.weights ?? DEFAULT_MATCHING_WEIGHTS;
  const thresholds = options.thresholds ?? DEFAULT_ALIGNMENT_THRESHOLDS;
  const calculatedAt = options.calculatedAt ?? new Date().toISOString();

  const requirements =
    options.requirementsOverride ??
    extractJobRequirements({
      title: jobInput.title,
      company: jobInput.company,
      description: jobInput.description,
      location: jobInput.location,
      arrangement: jobInput.arrangement,
    });

  const inventory = collectCandidateEvidence(profile);

  // Insufficient Evidence Gate 1: Job lacks structured core requirements
  if (requirements.insufficientRequirements) {
    return {
      algorithmVersion: MATCHING_ALGORITHM_VERSION,
      configVersion: MATCHING_CONFIG_VERSION,
      calculatedAt,
      sourceResumeId: profile.activeResumeId,
      stale: false,
      evidenceSufficiency: 'insufficient_job_requirements',
      fitScore: null,
      fitBand: 'Insufficient Evidence',
      summaryMessage: requirements.insufficiencyReason
        ? `Insufficient information to calculate a reliable match. ${requirements.insufficiencyReason}`
        : 'Insufficient information to calculate a reliable match.',
      nonPredictionNotice:
        'Matching evaluates documented resume-to-requirement overlap only; never a hiring probability.',
      requirements,
      dimensions: [],
      matchedEvidence: [],
      gaps: [
        {
          id: 'gap-insufficient-jd',
          category: 'insufficient_resume_information',
          requirement: 'Structured Job Requirements',
          message:
            requirements.insufficiencyReason ||
            'No concrete required skills or technical criteria found in job description.',
        },
      ],
      recommendations: [
        'Paste a complete job description listing specific required technologies, responsibilities, or experience expectations.',
      ],
    };
  }

  // Insufficient Evidence Gate 2: Resume unavailable / failed / OCR needed / empty
  if (!inventory.hasUsableResumeEvidence) {
    const missingGaps: QualificationGapItem[] = requirements.requiredSkills.map((req) => ({
      id: `gap-req-${req.canonicalId}`,
      category: 'insufficient_resume_information',
      requirement: req.name,
      message: `${req.name} is required by this job, but verified resume evidence is unavailable.`,
    }));

    return {
      algorithmVersion: MATCHING_ALGORITHM_VERSION,
      configVersion: MATCHING_CONFIG_VERSION,
      calculatedAt,
      sourceResumeId: profile.activeResumeId,
      stale: false,
      evidenceSufficiency: 'insufficient_resume_evidence',
      fitScore: null,
      fitBand: 'Insufficient Evidence',
      summaryMessage: inventory.unusableReason
        ? `Insufficient information to calculate a reliable match. ${inventory.unusableReason}`
        : 'Insufficient information to calculate a reliable match from your resume.',
      nonPredictionNotice:
        'Matching evaluates documented resume-to-requirement overlap only; never a hiring probability.',
      requirements,
      dimensions: [],
      matchedEvidence: [],
      gaps: missingGaps,
      recommendations: [
        'Upload a readable text-based PDF resume and verify extracted entries in Profile & Resume before scoring roles.',
      ],
    };
  }

  const matchedEvidence: MatchedRequirementEvidence[] = [];
  const gaps: QualificationGapItem[] = [];
  const dimensions: MatchingDimensionResult[] = [];
  const recommendations: string[] = [];

  // Dimension A: Required Skills (50%)
  if (requirements.requiredSkills.length > 0) {
    let earnedWeight = 0;
    let maxWeight = 0;
    let supportedCount = 0;
    let partialCount = 0;

    for (const req of requirements.requiredSkills) {
      maxWeight += req.importanceWeight;
      const cand = inventory.skillsByCanonical.get(req.canonicalId);

      if (!cand) {
        gaps.push({
          id: `gap-req-${req.canonicalId}`,
          category: 'required_skill_not_evidenced',
          requirement: req.name,
          message: `${req.name} is required by this job, but no supporting ${req.name} experience was found in the supplied resume.`,
        });
        recommendations.push(
          `Clarify or develop ${req.name} experience if applicable before applying—no supporting evidence is present in your resume.`
        );
        continue;
      }

      // Check project-only restriction OR insufficient duration for skill-specific years
      const failsYearsCheck =
        req.minYearsRequired !== null &&
        (inventory.documentedYearsExperience === null ||
          inventory.documentedYearsExperience < req.minYearsRequired);

      if (cand.fromProjectOnly || failsYearsCheck) {
        const credit = 0.5;
        earnedWeight += req.importanceWeight * credit;
        partialCount += 1;

        const reasonDetail = cand.fromProjectOnly
          ? `${req.name} appears in ${cand.sourceSection}, which is project/coursework evidence rather than professional employment.`
          : `${req.name} is evidenced in ${cand.sourceSection}, but ${req.minYearsRequired} years of professional experience are not established.`;

        matchedEvidence.push({
          requirementId: req.id,
          requirementLabel: req.name,
          requirementType: 'required_skill',
          status: 'partial_evidence',
          creditWeight: credit,
          candidateEvidence: `${cand.canonicalName} documented in ${cand.sourceSection}`,
          sourceSection: cand.sourceSection,
          sourcePage: cand.sourcePage,
          sourceExcerpt: cand.sourceExcerpt,
          verificationState: cand.verificationState,
          explanation: reasonDetail,
        });
      } else {
        earnedWeight += req.importanceWeight * 1.0;
        supportedCount += 1;

        matchedEvidence.push({
          requirementId: req.id,
          requirementLabel: req.name,
          requirementType: 'required_skill',
          status: 'supported',
          creditWeight: 1.0,
          candidateEvidence: `${cand.canonicalName} listed in ${cand.sourceSection}`,
          sourceSection: cand.sourceSection,
          sourcePage: cand.sourcePage,
          sourceExcerpt: cand.sourceExcerpt,
          verificationState: cand.verificationState,
          explanation: `Directly supported by ${cand.sourceSection}${cand.sourcePage ? ` (Page ${cand.sourcePage})` : ''}.`,
        });
      }
    }

    dimensions.push({
      dimension: 'requiredSkills',
      label: 'Required Skills Alignment',
      configuredWeight: weights.requiredSkills,
      applicable: true,
      earnedScore: maxWeight > 0 ? earnedWeight / maxWeight : 0,
      explanation: `${supportedCount} fully supported, ${partialCount} partial evidence out of ${requirements.requiredSkills.length} required skills.`,
    });
  } else {
    dimensions.push({
      dimension: 'requiredSkills',
      label: 'Required Skills Alignment',
      configuredWeight: weights.requiredSkills,
      applicable: false,
      earnedScore: null,
      explanation: 'No specific mandatory skills identified in job description.',
    });
  }

  // Dimension B: Experience Alignment (25%)
  if (requirements.experience.minYears !== null) {
    const reqYears = requirements.experience.minYears;
    const candYears = inventory.documentedYearsExperience;

    if (candYears === null) {
      gaps.push({
        id: 'gap-exp-unverified',
        category: 'experience_not_verified',
        requirement: `${reqYears}+ years experience`,
        message: `Role asks for ${reqYears}+ years of experience, but total professional experience duration is unavailable in the supplied resume.`,
      });
      recommendations.push(
        `Add explicit start and end employment dates in your resume review so your experience duration against ${reqYears}+ years can be verified.`
      );
      dimensions.push({
        dimension: 'experience',
        label: 'Relevant Experience Alignment',
        configuredWeight: weights.experience,
        applicable: true,
        earnedScore: 0,
        explanation: `Experience duration unavailable in resume (job specifies ${reqYears}+ years).`,
      });
    } else {
      const ratio = Math.min(1, candYears / reqYears);
      const status = ratio >= 1 ? 'supported' : 'partial_evidence';
      matchedEvidence.push({
        requirementId: 'req-experience',
        requirementLabel: `${reqYears}+ years experience`,
        requirementType: 'experience',
        status,
        creditWeight: ratio,
        candidateEvidence: `${candYears} years documented employment history`,
        sourceSection: 'Verified Profile / Employment Dates',
        sourcePage: null,
        sourceExcerpt: `${candYears} years`,
        verificationState: profile.resumeStatus === 'customer_verified' ? 'customer_verified' : 'directly_extracted',
        explanation:
          ratio >= 1
            ? `Documented ${candYears} years meets ${reqYears}+ year requirement.`
            : `Documented ${candYears} years is below the stated ${reqYears}+ year target.`,
      });
      dimensions.push({
        dimension: 'experience',
        label: 'Relevant Experience Alignment',
        configuredWeight: weights.experience,
        applicable: true,
        earnedScore: ratio,
        explanation: `${candYears} years documented vs ${reqYears}+ years required.`,
      });
    }
  } else {
    dimensions.push({
      dimension: 'experience',
      label: 'Relevant Experience Alignment',
      configuredWeight: weights.experience,
      applicable: false,
      earnedScore: null,
      explanation: 'Job description did not state an explicit numeric years-of-experience requirement.',
    });
  }

  // Dimension C: Education & Certification Alignment (10%)
  if (requirements.educationAndCertifications.length > 0) {
    let earnedEdu = 0;
    for (const reqEdu of requirements.educationAndCertifications) {
      if (reqEdu.isCertification) {
        const certHit = inventory.certificationItems.find((c) =>
          c.name.toLowerCase().includes(reqEdu.label.toLowerCase()) ||
          reqEdu.label.toLowerCase().includes(c.name.toLowerCase())
        );
        if (certHit) {
          earnedEdu += 1;
          matchedEvidence.push({
            requirementId: reqEdu.id,
            requirementLabel: reqEdu.label,
            requirementType: 'certification',
            status: 'supported',
            creditWeight: 1,
            candidateEvidence: certHit.name,
            sourceSection: 'Certifications Section',
            sourcePage: certHit.sourcePage,
            sourceExcerpt: certHit.name,
            verificationState: certHit.verificationState,
            explanation: 'Explicitly listed certification matches job requirement.',
          });
        } else {
          gaps.push({
            id: `gap-${reqEdu.id}`,
            category: 'certification_not_evidenced',
            requirement: reqEdu.label,
            message: `${reqEdu.label} is listed by this role, but no matching certification was found in the supplied resume.`,
          });
        }
      } else {
        const degText = inventory.educationItems
          .map((e) => `${e.degreeText} ${e.details}`)
          .join(' ')
          .toLowerCase();
        const degLower = reqEdu.label.toLowerCase();
        const matchedDeg = inventory.educationItems.find((e) => {
          const dt = `${e.degreeText} ${e.details}`.toLowerCase();
          if (/master|m\.?s\.?|m\.?tech|mba/i.test(degLower)) {
            return /\b(master|m\.?s\.?|m\.?tech|m\.?b\.?a\.?|ph\.?d)\b/i.test(dt);
          }
          if (/bachelor|b\.?s\.?|b\.?tech|b\.?e\.?|b\.?a\.?/i.test(degLower)) {
            return /\b(bachelor|b\.?s\.?|b\.?tech|b\.?e\.?|b\.?a\.?|b\.?des|b\.?com|master|m\.?s\.?|m\.?tech|mba|ph\.?d)\b/i.test(
              dt
            );
          }
          const fieldHint = degLower.replace(/^degree\s+in\s+/i, '').trim();
          return (fieldHint.length >= 3 && dt.includes(fieldHint)) || degText.includes(degLower);
        });

        if (matchedDeg) {
          earnedEdu += 1;
          matchedEvidence.push({
            requirementId: reqEdu.id,
            requirementLabel: reqEdu.label,
            requirementType: 'education',
            status: 'supported',
            creditWeight: 1,
            candidateEvidence: matchedDeg.details,
            sourceSection: 'Education Section',
            sourcePage: matchedDeg.sourcePage,
            sourceExcerpt: matchedDeg.details.slice(0, 180),
            verificationState: matchedDeg.verificationState,
            explanation: `Documented academic credential aligns with ${reqEdu.label}.`,
          });
        } else {
          gaps.push({
            id: `gap-${reqEdu.id}`,
            category: 'education_not_verified',
            requirement: reqEdu.label,
            message: `${reqEdu.label} is referenced by this role, but supporting education credentials were not found or verified in the supplied resume.`,
          });
        }
      }
    }

    dimensions.push({
      dimension: 'educationAndCerts',
      label: 'Education & Certifications Alignment',
      configuredWeight: weights.educationAndCerts,
      applicable: true,
      earnedScore: earnedEdu / requirements.educationAndCertifications.length,
      explanation: `${earnedEdu} of ${requirements.educationAndCertifications.length} specified credentials verified.`,
    });
  } else {
    dimensions.push({
      dimension: 'educationAndCerts',
      label: 'Education & Certifications Alignment',
      configuredWeight: weights.educationAndCerts,
      applicable: false,
      earnedScore: null,
      explanation: 'No explicit education or certification criteria extracted from job description.',
    });
  }

  // Dimension D: Preferred Skills (10%)
  if (requirements.preferredSkills.length > 0) {
    let earnedPref = 0;
    for (const pref of requirements.preferredSkills) {
      const cand = inventory.skillsByCanonical.get(pref.canonicalId);
      if (cand) {
        earnedPref += cand.fromProjectOnly ? 0.5 : 1.0;
        matchedEvidence.push({
          requirementId: pref.id,
          requirementLabel: pref.name,
          requirementType: 'preferred_skill',
          status: cand.fromProjectOnly ? 'partial_evidence' : 'supported',
          creditWeight: cand.fromProjectOnly ? 0.5 : 1.0,
          candidateEvidence: `${cand.canonicalName} in ${cand.sourceSection}`,
          sourceSection: cand.sourceSection,
          sourcePage: cand.sourcePage,
          sourceExcerpt: cand.sourceExcerpt,
          verificationState: cand.verificationState,
          explanation: `Optional preferred skill evidenced in ${cand.sourceSection}.`,
        });
      } else {
        gaps.push({
          id: `gap-pref-${pref.canonicalId}`,
          category: 'preferred_skill_not_evidenced',
          requirement: pref.name,
          message: `${pref.name} is listed as preferred, and no supporting evidence was found in the supplied resume.`,
        });
      }
    }

    dimensions.push({
      dimension: 'preferredSkills',
      label: 'Preferred Skills Alignment',
      configuredWeight: weights.preferredSkills,
      applicable: true,
      earnedScore: earnedPref / requirements.preferredSkills.length,
      explanation: `${Math.round(earnedPref * 10) / 10} of ${requirements.preferredSkills.length} preferred skills evidenced.`,
    });
  } else {
    dimensions.push({
      dimension: 'preferredSkills',
      label: 'Preferred Skills Alignment',
      configuredWeight: weights.preferredSkills,
      applicable: false,
      earnedScore: null,
      explanation: 'No optional preferred skills specified separately in job description.',
    });
  }

  // Dimension E: Responsibility Alignment (5%)
  if (requirements.responsibilities.length > 0) {
    let respHits = 0;
    for (const resp of requirements.responsibilities) {
      const hitBlock = inventory.employmentTextBlocks.find((blk) => {
        const lower = blk.text.toLowerCase();
        const overlapCount = resp.keywords.filter((kw) => lower.includes(kw)).length;
        return overlapCount >= 2;
      });
      if (hitBlock) {
        respHits += 1;
        matchedEvidence.push({
          requirementId: resp.id,
          requirementLabel: resp.text.slice(0, 90),
          requirementType: 'responsibility',
          status: 'supported',
          creditWeight: 1,
          candidateEvidence: hitBlock.text.slice(0, 140),
          sourceSection: 'Employment History',
          sourcePage: hitBlock.sourcePage,
          sourceExcerpt: hitBlock.text.slice(0, 160),
          verificationState: hitBlock.verificationState,
          explanation: 'Documented work responsibility aligns with multiple domain keywords.',
        });
      }
    }

    dimensions.push({
      dimension: 'responsibilities',
      label: 'Responsibility Alignment',
      configuredWeight: weights.responsibilities,
      applicable: true,
      earnedScore: respHits / requirements.responsibilities.length,
      explanation: `${respHits} of ${requirements.responsibilities.length} documented role responsibilities aligned with prior work history.`,
    });
  } else {
    dimensions.push({
      dimension: 'responsibilities',
      label: 'Responsibility Alignment',
      configuredWeight: weights.responsibilities,
      applicable: false,
      earnedScore: null,
      explanation: 'No distinct responsibility bullets extracted for scoring.',
    });
  }

  // Final Weighted Calculation across applicable dimensions ONLY
  const applicable = dimensions.filter((d) => d.applicable && d.earnedScore !== null);
  const totalApplicableWeight = applicable.reduce((acc, d) => acc + d.configuredWeight, 0);

  if (applicable.length === 0 || totalApplicableWeight <= 0) {
    return {
      algorithmVersion: MATCHING_ALGORITHM_VERSION,
      configVersion: MATCHING_CONFIG_VERSION,
      calculatedAt,
      sourceResumeId: profile.activeResumeId,
      stale: false,
      evidenceSufficiency: 'insufficient_job_requirements',
      fitScore: null,
      fitBand: 'Insufficient Evidence',
      summaryMessage: 'Insufficient information to calculate a reliable match.',
      nonPredictionNotice:
        'Matching evaluates documented resume-to-requirement overlap only; never a hiring probability.',
      requirements,
      dimensions,
      matchedEvidence,
      gaps,
      recommendations: ['Ensure both job requirements and resume evidence contain verifiable criteria.'],
    };
  }

  const weightedSum = applicable.reduce(
    (acc, d) => acc + d.configuredWeight * (d.earnedScore ?? 0),
    0
  );
  const fitScore = Math.max(0, Math.min(100, Math.round((weightedSum / totalApplicableWeight) * 100)));
  const fitBand = classifyAlignmentScore(fitScore, thresholds);

  const verifiedMatchesCount = matchedEvidence.filter((m) => m.status === 'supported').length;
  const summaryMessage =
    fitScore === 0
      ? `0% alignment: none of the ${requirements.requiredSkills.length} required job skills or qualifications are currently evidenced in your resume.`
      : `${fitScore}% (${fitBand}): ${verifiedMatchesCount} supported match(es) verified against ${requirements.requiredSkills.length} required skill(s).`;

  if (recommendations.length === 0 && fitScore < 80) {
    recommendations.push(
      'Review missing or unverified requirements above; expand relevant verified work bullets accurately where experience exists.'
    );
  }

  return {
    algorithmVersion: MATCHING_ALGORITHM_VERSION,
    configVersion: MATCHING_CONFIG_VERSION,
    calculatedAt,
    sourceResumeId: profile.activeResumeId,
    stale: false,
    evidenceSufficiency: verifiedMatchesCount === 0 && matchedEvidence.length === 0 ? 'insufficient_overlap' : 'sufficient',
    fitScore,
    fitBand,
    summaryMessage,
    nonPredictionNotice:
      'Compatibility score reflects documented resume-to-requirement alignment (v2026-04), not an interview guarantee or hiring probability.',
    requirements,
    dimensions,
    matchedEvidence,
    gaps,
    recommendations: Array.from(new Set(recommendations)).slice(0, 6),
  };
}

/**
 * Validates optional AI/LLM match interpretation output against actual extracted job requirements
 * and verified resume records. Rejects unsupported skills, invented evidence, and arbitrary scores.
 */
export function validateAiMatchInterpretation(
  report: JobMatchReport,
  aiOutput: {
    proposedScore?: number;
    claimedMatches?: Array<{ requirementId?: string; skill?: string; evidenceText?: string }>;
  },
  profile: CareerProfile
): {
  acceptedMatches: MatchedRequirementEvidence[];
  rejectedClaims: string[];
  scoreOverrideAllowed: false;
} {
  const rejectedClaims: string[] = [];
  const acceptedMatches: MatchedRequirementEvidence[] = [];

  if (typeof aiOutput.proposedScore === 'number') {
    rejectedClaims.push(`proposedScore:${aiOutput.proposedScore} (deterministic scoring enforced)`);
  }

  const validReqIds = new Set([
    ...report.requirements.requiredSkills.map((r) => r.id),
    ...report.requirements.preferredSkills.map((r) => r.id),
  ]);
  const rawProfileCorpus = [
    profile.resumeRawText,
    ...profile.extractedFacts.filter((f) => f.verified || f.source === 'extracted').map((f) => f.detail),
    ...flattenCategorizedSkills(profile.structuredResume.skills),
  ]
    .join(' ')
    .toLowerCase();

  for (const claim of aiOutput.claimedMatches ?? []) {
    const reqOk = claim.requirementId && validReqIds.has(claim.requirementId);
    const skillClean = (claim.skill || '').trim();
    const skillNorm = normalizeSkillTerm(skillClean);
    const skillInCorpus =
      skillClean.length > 0 &&
      (rawProfileCorpus.includes(skillClean.toLowerCase()) ||
        rawProfileCorpus.includes(skillNorm.canonicalName.toLowerCase()));
    const evidenceInCorpus =
      typeof claim.evidenceText === 'string' &&
      claim.evidenceText.trim().length >= 8 &&
      rawProfileCorpus.includes(claim.evidenceText.trim().toLowerCase());

    if (!reqOk || !skillInCorpus || !evidenceInCorpus) {
      rejectedClaims.push(
        `ai_match:${skillClean || claim.requirementId || 'unknown'}`
      );
      continue;
    }

    acceptedMatches.push({
      requirementId: claim.requirementId!,
      requirementLabel: skillNorm.canonicalName,
      requirementType: 'required_skill',
      status: 'supported',
      creditWeight: 1,
      candidateEvidence: claim.evidenceText!.trim(),
      sourceSection: 'AI-Assisted Interpretation (Grounded)',
      sourcePage: null,
      sourceExcerpt: claim.evidenceText!.trim().slice(0, 180),
      verificationState: 'directly_extracted',
      explanation: 'Grounded AI interpretation confirmed against resume corpus.',
    });
  }

  return {
    acceptedMatches,
    rejectedClaims,
    scoreOverrideAllowed: false,
  };
}
