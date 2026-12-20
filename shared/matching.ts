export const MATCHING_ALGORITHM_VERSION = '2026-04-evidence-v2';
export const MATCHING_CONFIG_VERSION = 'weights-50-25-10-10-5-v1';

export type AlignmentClassification =
  | 'Strong Alignment'
  | 'Moderate Alignment'
  | 'Limited Alignment'
  | 'Insufficient Evidence';

export type EvidenceSufficiencyStatus =
  | 'sufficient'
  | 'insufficient_job_requirements'
  | 'insufficient_resume_evidence'
  | 'insufficient_overlap'
  | 'stale_legacy_result';

export type RequirementCategory =
  | 'language'
  | 'framework'
  | 'library'
  | 'database'
  | 'tool'
  | 'platform'
  | 'domain';

export type MatchEvidenceStatus =
  | 'supported'
  | 'partial_evidence'
  | 'not_evidenced'
  | 'unverified';

export interface MatchingWeightsConfig {
  requiredSkills: number;
  experience: number;
  educationAndCerts: number;
  preferredSkills: number;
  responsibilities: number;
}

export const DEFAULT_MATCHING_WEIGHTS: MatchingWeightsConfig = {
  requiredSkills: 0.5,
  experience: 0.25,
  educationAndCerts: 0.1,
  preferredSkills: 0.1,
  responsibilities: 0.05,
};

export interface AlignmentThresholdsConfig {
  strongMin: number;
  moderateMin: number;
}

export const DEFAULT_ALIGNMENT_THRESHOLDS: AlignmentThresholdsConfig = {
  strongMin: 80,
  moderateMin: 60,
};

export interface ExtractedJobSkillRequirement {
  id: string;
  canonicalId: string;
  name: string;
  originalText: string;
  category: RequirementCategory;
  required: boolean;
  importanceWeight: number;
  minYearsRequired: number | null;
  sourceExcerpt: string;
  confidence: 'explicit' | 'context_supported';
}

export interface ExtractedExperienceRequirement {
  minYears: number | null;
  seniorityLabel: string | null;
  domainFocus: string | null;
  sourceExcerpt: string | null;
}

export interface ExtractedEducationRequirement {
  id: string;
  label: string;
  degreePattern: string | null;
  fieldFocus: string | null;
  required: boolean;
  isCertification: boolean;
  sourceExcerpt: string;
}

export interface ExtractedJobResponsibility {
  id: string;
  text: string;
  keywords: string[];
  sourceExcerpt: string;
}

export interface StructuredJobRequirements {
  roleTitle: string;
  department: string | null;
  employmentType: string | null;
  workArrangement: string | null;
  industry: string | null;
  requiredSkills: ExtractedJobSkillRequirement[];
  preferredSkills: ExtractedJobSkillRequirement[];
  experience: ExtractedExperienceRequirement;
  educationAndCertifications: ExtractedEducationRequirement[];
  responsibilities: ExtractedJobResponsibility[];
  boilerplateFilteredCount: number;
  insufficientRequirements: boolean;
  insufficiencyReason: string | null;
}

export interface MatchedRequirementEvidence {
  requirementId: string;
  requirementLabel: string;
  requirementType: 'required_skill' | 'preferred_skill' | 'experience' | 'education' | 'certification' | 'responsibility';
  status: MatchEvidenceStatus;
  creditWeight: number;
  candidateEvidence: string | null;
  sourceSection: string | null;
  sourcePage: number | null;
  sourceExcerpt: string | null;
  verificationState: 'customer_verified' | 'directly_extracted' | 'unavailable';
  explanation: string;
}

export interface QualificationGapItem {
  id: string;
  category:
    | 'required_skill_not_evidenced'
    | 'preferred_skill_not_evidenced'
    | 'experience_not_verified'
    | 'education_not_verified'
    | 'certification_not_evidenced'
    | 'insufficient_resume_information';
  requirement: string;
  message: string;
}

export interface MatchingDimensionResult {
  dimension: 'requiredSkills' | 'experience' | 'educationAndCerts' | 'preferredSkills' | 'responsibilities';
  label: string;
  configuredWeight: number;
  applicable: boolean;
  earnedScore: number | null; // 0..1 when applicable
  explanation: string;
}

export interface JobMatchReport {
  algorithmVersion: string;
  configVersion: string;
  calculatedAt: string;
  sourceResumeId: string | null;
  stale: boolean;
  evidenceSufficiency: EvidenceSufficiencyStatus;
  fitScore: number | null;
  fitBand: AlignmentClassification;
  summaryMessage: string;
  nonPredictionNotice: string;
  requirements: StructuredJobRequirements;
  dimensions: MatchingDimensionResult[];
  matchedEvidence: MatchedRequirementEvidence[];
  gaps: QualificationGapItem[];
  recommendations: string[];
}

export interface CanonicalSkillEntry {
  canonicalId: string;
  canonicalName: string;
  category: RequirementCategory;
  aliases: string[];
  /** Aliases that only match when case matches or explicit tech context exists */
  strictCaseAliases?: string[];
}

export const SKILL_TAXONOMY: readonly CanonicalSkillEntry[] = [
  { canonicalId: 'javascript', canonicalName: 'JavaScript', category: 'language', aliases: ['JavaScript', 'ECMAScript', 'ES6', 'ES2022', 'ES2020'], strictCaseAliases: ['JS'] },
  { canonicalId: 'typescript', canonicalName: 'TypeScript', category: 'language', aliases: ['TypeScript'], strictCaseAliases: ['TS'] },
  { canonicalId: 'python', canonicalName: 'Python', category: 'language', aliases: ['Python', 'Python3', 'Python 3'] },
  { canonicalId: 'java', canonicalName: 'Java', category: 'language', aliases: ['Java', 'Java 17', 'Java 21', 'JDK', 'JVM'] },
  { canonicalId: 'golang', canonicalName: 'Go', category: 'language', aliases: ['Golang', 'Go language'], strictCaseAliases: ['Go'] },
  { canonicalId: 'rust', canonicalName: 'Rust', category: 'language', aliases: ['Rust'], strictCaseAliases: ['Rust'] },
  { canonicalId: 'cplusplus', canonicalName: 'C++', category: 'language', aliases: ['C++', 'CPP'] },
  { canonicalId: 'csharp', canonicalName: 'C#', category: 'language', aliases: ['C#', '.NET', 'ASP.NET'] },
  { canonicalId: 'sql', canonicalName: 'SQL', category: 'language', aliases: ['SQL', 'T-SQL', 'PL/SQL'] },
  { canonicalId: 'ruby', canonicalName: 'Ruby', category: 'language', aliases: ['Ruby', 'Ruby on Rails', 'Rails'] },
  { canonicalId: 'kotlin', canonicalName: 'Kotlin', category: 'language', aliases: ['Kotlin'] },
  { canonicalId: 'swift', canonicalName: 'Swift', category: 'language', aliases: ['Swift'] },
  { canonicalId: 'react', canonicalName: 'React', category: 'framework', aliases: ['React', 'React.js', 'ReactJS'] },
  { canonicalId: 'angular', canonicalName: 'Angular', category: 'framework', aliases: ['Angular', 'AngularJS'] },
  { canonicalId: 'vuejs', canonicalName: 'Vue.js', category: 'framework', aliases: ['Vue.js', 'VueJS', 'Vue'] },
  { canonicalId: 'nextjs', canonicalName: 'Next.js', category: 'framework', aliases: ['Next.js', 'NextJS'] },
  { canonicalId: 'nodejs', canonicalName: 'Node.js', category: 'framework', aliases: ['Node.js', 'NodeJS'], strictCaseAliases: ['Node'] },
  { canonicalId: 'express', canonicalName: 'Express', category: 'framework', aliases: ['Express.js', 'ExpressJS', 'Express'] },
  { canonicalId: 'fastapi', canonicalName: 'FastAPI', category: 'framework', aliases: ['FastAPI'] },
  { canonicalId: 'django', canonicalName: 'Django', category: 'framework', aliases: ['Django'] },
  { canonicalId: 'spring_boot', canonicalName: 'Spring Boot', category: 'framework', aliases: ['Spring Boot', 'Spring Framework'] },
  { canonicalId: 'graphql', canonicalName: 'GraphQL', category: 'library', aliases: ['GraphQL', 'Apollo GraphQL'] },
  { canonicalId: 'tailwind', canonicalName: 'Tailwind CSS', category: 'framework', aliases: ['Tailwind CSS', 'TailwindCSS'] },
  { canonicalId: 'postgresql', canonicalName: 'PostgreSQL', category: 'database', aliases: ['PostgreSQL', 'Postgres', 'PSQL'] },
  { canonicalId: 'mysql', canonicalName: 'MySQL', category: 'database', aliases: ['MySQL'] },
  { canonicalId: 'mongodb', canonicalName: 'MongoDB', category: 'database', aliases: ['MongoDB', 'Mongo'] },
  { canonicalId: 'redis', canonicalName: 'Redis', category: 'database', aliases: ['Redis'] },
  { canonicalId: 'sqlite', canonicalName: 'SQLite', category: 'database', aliases: ['SQLite'] },
  { canonicalId: 'snowflake', canonicalName: 'Snowflake', category: 'database', aliases: ['Snowflake'] },
  { canonicalId: 'elasticsearch', canonicalName: 'Elasticsearch', category: 'database', aliases: ['Elasticsearch'] },
  { canonicalId: 'dynamodb', canonicalName: 'DynamoDB', category: 'database', aliases: ['DynamoDB'] },
  { canonicalId: 'kafka', canonicalName: 'Kafka', category: 'tool', aliases: ['Apache Kafka', 'Kafka'] },
  { canonicalId: 'docker', canonicalName: 'Docker', category: 'tool', aliases: ['Docker', 'Containers'] },
  { canonicalId: 'kubernetes', canonicalName: 'Kubernetes', category: 'platform', aliases: ['Kubernetes', 'K8s', 'Amazon EKS', 'AWS EKS', 'GKE'] },
  { canonicalId: 'terraform', canonicalName: 'Terraform', category: 'tool', aliases: ['Terraform', 'HCL'] },
  { canonicalId: 'git', canonicalName: 'Git', category: 'tool', aliases: ['Git', 'GitHub', 'GitLab'] },
  { canonicalId: 'playwright', canonicalName: 'Playwright', category: 'tool', aliases: ['Playwright'] },
  { canonicalId: 'prometheus', canonicalName: 'Prometheus', category: 'tool', aliases: ['Prometheus'] },
  { canonicalId: 'grafana', canonicalName: 'Grafana', category: 'tool', aliases: ['Grafana'] },
  { canonicalId: 'figma', canonicalName: 'Figma', category: 'tool', aliases: ['Figma'] },
  { canonicalId: 'aws', canonicalName: 'AWS', category: 'platform', aliases: ['Amazon Web Services', 'AWS'] },
  { canonicalId: 'gcp', canonicalName: 'Google Cloud', category: 'platform', aliases: ['Google Cloud', 'Google Cloud Platform', 'GCP'] },
  { canonicalId: 'azure', canonicalName: 'Azure', category: 'platform', aliases: ['Microsoft Azure', 'Azure'] },
  { canonicalId: 'linux', canonicalName: 'Linux', category: 'platform', aliases: ['Linux', 'Ubuntu', 'Debian'] },
  { canonicalId: 'ci_cd', canonicalName: 'CI/CD', category: 'domain', aliases: ['CI/CD', 'GitHub Actions', 'Continuous Integration', 'Continuous Delivery'] },
  { canonicalId: 'microservices', canonicalName: 'Microservices', category: 'domain', aliases: ['Microservices', 'Microservice Architecture'] },
  { canonicalId: 'distributed_systems', canonicalName: 'Distributed Systems', category: 'domain', aliases: ['Distributed Systems', 'Distributed Architecture'] },
  { canonicalId: 'machine_learning', canonicalName: 'Machine Learning', category: 'domain', aliases: ['Machine Learning', 'Deep Learning'], strictCaseAliases: ['ML'] },
  { canonicalId: 'financial_modeling', canonicalName: 'Financial Modeling', category: 'domain', aliases: ['Financial Modeling', 'Financial Analysis'] },
  { canonicalId: 'gaap', canonicalName: 'GAAP Accounting', category: 'domain', aliases: ['GAAP Accounting', 'GAAP', 'IFRS'] },
  { canonicalId: 'supply_chain', canonicalName: 'Supply Chain', category: 'domain', aliases: ['Supply Chain', 'Procurement Logistics'] },
  { canonicalId: 'product_strategy', canonicalName: 'Product Strategy', category: 'domain', aliases: ['Product Strategy', 'Product Roadmap'] },
  { canonicalId: 'ux_research', canonicalName: 'UX Research', category: 'domain', aliases: ['UX Research', 'Usability Testing', 'Design Systems'] },
];

const ALIAS_LOOKUP = new Map<string, CanonicalSkillEntry>();
for (const entry of SKILL_TAXONOMY) {
  for (const a of entry.aliases) {
    ALIAS_LOOKUP.set(a.toLowerCase(), entry);
  }
  for (const s of entry.strictCaseAliases ?? []) {
    ALIAS_LOOKUP.set(s.toLowerCase(), entry);
  }
}

export function normalizeSkillTerm(rawSkill: string): {
  canonicalId: string;
  canonicalName: string;
  originalText: string;
  category: RequirementCategory;
} {
  const clean = rawSkill.trim();
  const hit = ALIAS_LOOKUP.get(clean.toLowerCase());
  if (hit) {
    return {
      canonicalId: hit.canonicalId,
      canonicalName: hit.canonicalName,
      originalText: clean,
      category: hit.category,
    };
  }
  return {
    canonicalId: clean.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || clean.toLowerCase(),
    canonicalName: clean,
    originalText: clean,
    category: 'domain',
  };
}

export function escapeSkillRegExp(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findExactSkillAliasInText(
  text: string,
  entry: CanonicalSkillEntry
): string | null {
  for (const alias of entry.aliases) {
    const escaped = escapeSkillRegExp(alias);
    // Use non-alphanumeric left & right boundaries so "Java" does NOT match "JavaScript"
    const re = new RegExp(`(^|[^a-zA-Z0-9+#.])${escaped}(?=$|[^a-zA-Z0-9+#])`, 'i');
    const m = text.match(re);
    if (m) {
      return m[0].replace(/^[^a-zA-Z0-9+#.]+/, '').trim();
    }
  }
  for (const strictAlias of entry.strictCaseAliases ?? []) {
    const escaped = escapeSkillRegExp(strictAlias);
    const re = new RegExp(`(^|[^a-zA-Z0-9+#.])${escaped}(?=$|[^a-zA-Z0-9+#])`);
    const m = text.match(re);
    if (m) {
      // Guard "ML" to avoid false positives on "HTML"/"XML" (handled by left boundary already) or measurements; require word boundary
      if (strictAlias === 'ML' && !/\b(AI\/ML|ML\b|\bML,|data|model|python|pytorch|tensorflow)/i.test(text)) {
        continue;
      }
      return m[0].replace(/^[^a-zA-Z0-9+#.]+/, '').trim();
    }
  }
  return null;
}

export function classifyAlignmentScore(
  score: number | null,
  thresholds: AlignmentThresholdsConfig = DEFAULT_ALIGNMENT_THRESHOLDS
): AlignmentClassification {
  if (score === null || !Number.isFinite(score)) return 'Insufficient Evidence';
  if (score >= thresholds.strongMin) return 'Strong Alignment';
  if (score >= thresholds.moderateMin) return 'Moderate Alignment';
  return 'Limited Alignment';
}
