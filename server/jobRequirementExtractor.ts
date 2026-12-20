import {
  escapeSkillRegExp,
  ExtractedEducationRequirement,
  ExtractedJobResponsibility,
  ExtractedJobSkillRequirement,
  findExactSkillAliasInText,
  SKILL_TAXONOMY,
  StructuredJobRequirements,
} from '../shared/matching';

const BOILERPLATE_PATTERNS = [
  /^equal\s+opportunity\s+employer/i,
  /\beeo\b/i,
  /all\s+qualified\s+applicants\s+will\s+receive/i,
  /without\s+regard\s+to\s+(?:race|color|religion|gender|sex|age|disability|national\s+origin)/i,
  /^(?:benefits|perks|compensation\s*&\s*benefits|what\s+we\s+offer)\b/i,
  /\b(?:401k|health\s+insurance|dental|vision|unlimited\s+pto|parental\s+leave)\b/i,
  /^(?:about\s+us|about\s+the\s+company|who\s+we\s+are|our\s+mission|company\s+overview)\b/i,
];

const GENERIC_NON_SKILL_PHRASES = [
  /motivated\s+(?:professional|individual|self-starter|candidate)/i,
  /work\s+independently/i,
  /collaborate\s+with\s+(?:a\s+|cross-functional\s+)?team/i,
  /solve\s+(?:complex\s+)?problems/i,
  /contribute\s+to\s+organizational\s+success/i,
  /strong\s+(?:communication|interpersonal|written|verbal)\s+skills/i,
  /fast[-\s]?paced\s+environment/i,
  /attention\s+to\s+detail/i,
  /team\s+player/i,
];

type JdBlockKind = 'general' | 'required' | 'preferred' | 'responsibilities' | 'boilerplate';

function classifyJdBlockHeading(line: string): JdBlockKind | null {
  const clean = line.replace(/^[#*\-–—:\s]+|[:\s\-–—]+$/g, '').trim().toLowerCase();
  if (!clean || clean.length > 64) return null;

  if (/^(about\s+us|about\s+the\s+company|who\s+we\s+are|benefits|perks|what\s+we\s+offer|eeo|equal\s+opportunity)$/.test(clean)) {
    return 'boilerplate';
  }
  if (/^(preferred|preferred\s+qualifications|nice\s+to\s+have|bonus|bonus\s+points|pluses|desirable|good\s+to\s+have|optional)$/.test(clean)) {
    return 'preferred';
  }
  if (/^(requirements|required\s+qualifications|minimum\s+qualifications|basic\s+qualifications|must\s+have|what\s+you\s+bring|qualifications|technical\s+skills|skills\s+required)$/.test(clean)) {
    return 'required';
  }
  if (/^(responsibilities|key\s+responsibilities|what\s+you(?:'ll|\s+will)\s+do|role\s+overview|duties|day\s+to\s+day)$/.test(clean)) {
    return 'responsibilities';
  }
  return null;
}

function isPreferredClause(line: string): boolean {
  return /\b(preferred|nice\s+to\s+have|bonus|plus(?:es)?|optional(?:ly)?|desirable|ideally|advantageous)\b/i.test(
    line
  );
}

function isBoilerplateLine(line: string): boolean {
  return BOILERPLATE_PATTERNS.some((re) => re.test(line));
}

function extractSkillSpecificYears(line: string, matchedAlias: string): number | null {
  const escaped = escapeSkillRegExp(matchedAlias);
  const patternBefore = new RegExp(
    `(\\d+(?:\\.\\d+)?)\\s*\\+?\\s*years?(?:\\s+of)?(?:\\s+professional|\\s+hands-on|\\s+production)?\\s+(?:experience\\s+(?:with|in|using)\\s+)?[^.;,]*\\b${escaped}`,
    'i'
  );
  const match = line.match(patternBefore);
  if (match) {
    const val = Number.parseFloat(match[1]);
    if (Number.isFinite(val) && val > 0 && val <= 40) return val;
  }
  return null;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'will', 'work',
  'team', 'have', 'into', 'our', 'are', 'you', 'can', 'who', 'role', 'help',
  'across', 'using', 'other', 'able', 'good', 'strong', 'skills', 'experience',
  'independently', 'motivated', 'professional', 'collaborate', 'organizational',
  'success', 'problems', 'solve', 'contribute', 'company',
]);

function extractKeywordsFromSentence(sentence: string): string[] {
  return Array.from(
    new Set(
      sentence
        .toLowerCase()
        .replace(/[^a-z0-9+#.\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !STOP_WORDS.has(w))
    )
  ).slice(0, 8);
}

export function extractJobRequirements(params: {
  title: string;
  company?: string;
  description: string;
  location?: string;
  arrangement?: string;
}): StructuredJobRequirements {
  const roleTitle = params.title.trim() || 'Target Role';
  const rawDescription = params.description.trim();

  if (!rawDescription) {
    return {
      roleTitle,
      department: null,
      employmentType: null,
      workArrangement: params.arrangement || null,
      industry: null,
      requiredSkills: [],
      preferredSkills: [],
      experience: { minYears: null, seniorityLabel: null, domainFocus: null, sourceExcerpt: null },
      educationAndCertifications: [],
      responsibilities: [],
      boilerplateFilteredCount: 0,
      insufficientRequirements: true,
      insufficiencyReason:
        'Matching unavailable: job description text is empty; no job requirements can be evaluated.',
    };
  }

  // Split by newlines or sentence breaks while preserving context clauses cleanly
  const rawChunks = rawDescription
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let currentBlock: JdBlockKind = 'general';
  let boilerplateFilteredCount = 0;

  const skillMap = new Map<string, ExtractedJobSkillRequirement>();
  const educationList: ExtractedEducationRequirement[] = [];
  const respList: ExtractedJobResponsibility[] = [];
  let minYearsOverall: number | null = null;
  let experienceExcerpt: string | null = null;
  let seniorityLabel: string | null = null;
  let department: string | null = null;
  let employmentType: string | null = null;
  let workArrangement: string | null = params.arrangement || null;

  const seniorityMatch = `${roleTitle} ${rawDescription}`.match(
    /\b(Principal|Staff|Lead|Senior|Mid-Level|Junior|Associate|Director|VP)\b/i
  );
  if (seniorityMatch) seniorityLabel = seniorityMatch[1];

  const deptMatch = rawDescription.match(/\bDepartment\s*:\s*([A-Za-z0-9 &/-]{2,40})/i);
  if (deptMatch) department = deptMatch[1].trim();

  const empTypeMatch = rawDescription.match(/\b(Full-time|Part-time|Contract|Internship)\b/i);
  if (empTypeMatch) employmentType = empTypeMatch[1];

  const arrMatch = `${params.location || ''} ${rawDescription}`.match(/\b(Remote|Hybrid|On-site)\b/i);
  if (arrMatch) workArrangement = arrMatch[1];

  for (const chunk of rawChunks) {
    const cleanLine = chunk.replace(/^[-•*▪]\s*/, '').trim();
    if (!cleanLine) continue;

    const inlineHeader = cleanLine.match(
      /^(Requirements|Must Have|Preferred|Nice to Have|Bonus|Responsibilities|About Us|Benefits)\s*[:—-]\s*(.+)$/i
    );
    if (inlineHeader) {
      const mapped = classifyJdBlockHeading(inlineHeader[1]);
      if (mapped) currentBlock = mapped;
      const tail = inlineHeader[2].trim();
      if (currentBlock === 'boilerplate' || isBoilerplateLine(tail)) {
        boilerplateFilteredCount += 1;
        continue;
      }
      // Continue processing remainder inline below using tail
    } else {
      const blockSwitch = classifyJdBlockHeading(cleanLine);
      if (blockSwitch) {
        currentBlock = blockSwitch;
        continue;
      }
    }

    const effectiveText = inlineHeader ? inlineHeader[2].trim() : cleanLine;
    if (currentBlock === 'boilerplate' || isBoilerplateLine(effectiveText)) {
      boilerplateFilteredCount += 1;
      continue;
    }

    const isPreferred = currentBlock === 'preferred' || isPreferredClause(effectiveText);

    // 1. Scan controlled taxonomy aliases with strict token boundaries
    for (const entry of SKILL_TAXONOMY) {
      const matchedAlias = findExactSkillAliasInText(effectiveText, entry);
      if (!matchedAlias) continue;

      const skillSpecificYears = extractSkillSpecificYears(effectiveText, matchedAlias);
      const existing = skillMap.get(entry.canonicalId);
      if (existing) {
        // Deduplicate repeated mentions: elevate to required only if newly appearing in mandatory clause
        if (!isPreferred && !existing.required) {
          existing.required = true;
          existing.importanceWeight = 1.0;
          existing.sourceExcerpt = effectiveText.slice(0, 220);
        }
        if (skillSpecificYears !== null) {
          existing.minYearsRequired = Math.max(existing.minYearsRequired ?? 0, skillSpecificYears);
        }
        continue;
      }

      skillMap.set(entry.canonicalId, {
        id: `req-${entry.canonicalId}`,
        canonicalId: entry.canonicalId,
        name: entry.canonicalName,
        originalText: matchedAlias,
        category: entry.category,
        required: !isPreferred,
        importanceWeight: isPreferred ? 0.5 : 1.0,
        minYearsRequired: skillSpecificYears,
        sourceExcerpt: effectiveText.slice(0, 220),
        confidence: 'explicit',
      });
    }

    // 2. Also inspect roleTitle cleanly ONLY when concrete technical skills appear in title and not boilerplate
    if (roleTitle) {
      for (const entry of SKILL_TAXONOMY) {
        if (skillMap.has(entry.canonicalId)) continue;
        const inTitle = findExactSkillAliasInText(roleTitle, entry);
        if (inTitle) {
          skillMap.set(entry.canonicalId, {
            id: `req-${entry.canonicalId}`,
            canonicalId: entry.canonicalId,
            name: entry.canonicalName,
            originalText: inTitle,
            category: entry.category,
            required: true,
            importanceWeight: 1.0,
            minYearsRequired: null,
            sourceExcerpt: `Role title: ${roleTitle}`,
            confidence: 'context_supported',
          });
        }
      }
    }

    // 3. Experience requirement (explicit years mentioned cleanly outside boilerplate)
    const expMatch = effectiveText.match(
      /(?:minimum\s+of\s+|at\s+least\s+)?(\d+(?:\.\d+)?)\s*(?:[-–to]+\s*\d+(?:\.\d+)?)?\+?\s*years?(?:\s+of)?(?:\s+[a-z-]+){0,3}\s+experience/i
    );
    if (expMatch && !isPreferred) {
      const yrs = Number.parseFloat(expMatch[1]);
      if (Number.isFinite(yrs) && yrs > 0 && yrs <= 40) {
        if (minYearsOverall === null || yrs > minYearsOverall) {
          minYearsOverall = yrs;
          experienceExcerpt = effectiveText.slice(0, 220);
        }
      }
    }

    // 4. Education & Certification requirements
    const degMatch = effectiveText.match(
      /\b(Ph\.?D\.?|Master(?:'?s)?(?:\s+degree)?|M\.?S\.?|M\.?Tech|M\.?B\.?A\.?|Bachelor(?:'?s)?(?:\s+degree)?|B\.?S\.?|B\.?Tech|B\.?E\.?|B\.?A\.?|degree\s+in\s+[A-Za-z &]+)\b/i
    );
    if (degMatch) {
      const label = degMatch[0].trim();
      if (!educationList.some((e) => e.label.toLowerCase() === label.toLowerCase())) {
        educationList.push({
          id: `edu-req-${educationList.length + 1}`,
          label,
          degreePattern: label,
          fieldFocus: null,
          required: !isPreferred,
          isCertification: false,
          sourceExcerpt: effectiveText.slice(0, 220),
        });
      }
    }

    const certMatch = effectiveText.match(
      /\b(AWS\s+Certified[^,.;]*|SnowPro[^,.;]*|CKA|CPA|CFA|PMP|CISSP|Security\+|Google\s+Cloud\s+Certified[^,.;]*)\b/i
    );
    if (certMatch) {
      const certLabel = certMatch[0].trim();
      if (!educationList.some((e) => e.label.toLowerCase() === certLabel.toLowerCase())) {
        educationList.push({
          id: `cert-req-${educationList.length + 1}`,
          label: certLabel,
          degreePattern: null,
          fieldFocus: certLabel,
          required: !isPreferred,
          isCertification: true,
          sourceExcerpt: effectiveText.slice(0, 220),
        });
      }
    }

    // 5. Concrete Responsibilities (reject generic motivational filler lines)
    const isGenericFiller = GENERIC_NON_SKILL_PHRASES.some((re) => re.test(effectiveText));
    const looksLikeAction =
      currentBlock === 'responsibilities' ||
      /^(?:build|design|own|architect|develop|maintain|implement|manage|lead|optimize|deploy|audit|analyze|automate|scale|create|deliver)\b/i.test(
        effectiveText
      );
    if (looksLikeAction && !isGenericFiller && !isPreferred) {
      const kws = extractKeywordsFromSentence(effectiveText);
      if (kws.length >= 2) {
        respList.push({
          id: `resp-${respList.length + 1}`,
          text: effectiveText.slice(0, 200),
          keywords: kws,
          sourceExcerpt: effectiveText.slice(0, 220),
        });
      }
    }
  }

  const allSkills = Array.from(skillMap.values());
  const requiredSkills = allSkills.filter((s) => s.required);
  const preferredSkills = allSkills.filter((s) => !s.required);

  // Determine whether job requirements satisfy the minimum evidence threshold for numeric scoring
  const mandatoryEducations = educationList.filter((e) => e.required);
  const hasCoreRequirements =
    requiredSkills.length > 0 ||
    (minYearsOverall !== null && (mandatoryEducations.length > 0 || respList.length > 0));

  let insufficientRequirements = false;
  let insufficiencyReason: string | null = null;

  if (!rawDescription) {
    insufficientRequirements = true;
    insufficiencyReason = 'Matching unavailable: job description is empty.';
  } else if (!hasCoreRequirements) {
    insufficientRequirements = true;
    insufficiencyReason =
      preferredSkills.length > 0
        ? 'Job description lists only optional/preferred skills without mandatory required skills or concrete qualifications; insufficient evidence for a reliable score.'
        : 'Job description contains no recognizable mandatory technical skills or concrete qualification requirements; generic prose cannot generate a compatibility score.';
  }

  return {
    roleTitle,
    department,
    employmentType,
    workArrangement,
    industry: null,
    requiredSkills,
    preferredSkills,
    experience: {
      minYears: minYearsOverall,
      seniorityLabel,
      domainFocus: null,
      sourceExcerpt: experienceExcerpt,
    },
    educationAndCertifications: educationList,
    responsibilities: respList,
    boilerplateFilteredCount,
    insufficientRequirements,
    insufficiencyReason,
  };
}
