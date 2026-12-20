export type ResumeProcessingStatus =
  | 'not_uploaded'
  | 'uploaded'
  | 'processing'
  | 'completed'
  | 'completed_with_warnings'
  | 'ocr_required'
  | 'failed'
  | 'awaiting_customer_review'
  | 'customer_verified';

export type ExtractionMethod =
  | 'pdf_text'
  | 'ocr'
  | 'plain_text'
  | 'ai_assisted'
  | 'customer_edited'
  | 'legacy_unverified';

export interface FieldProvenance {
  field: string;
  valuePreview: string;
  documentId: string | null;
  pageNumber: number | null;
  sourceSnippet: string | null;
  method: ExtractionMethod;
  confidenceNote?: string | null;
}

export interface ResumePersonalInfo {
  fullName: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  links: string[];
}

export interface ResumeSummaryInfo {
  explicitSummary: string | null;
  explicitHeadline: string | null;
  aiSuggestedSummary: string | null;
}

export interface ResumeCategorizedSkills {
  technical: string[];
  languages: string[];
  frameworks: string[];
  databases: string[];
  tools: string[];
  platforms: string[];
  domain: string[];
  soft: string[];
}

export interface ResumeEmploymentItem {
  id: string;
  employer: string | null;
  title: string | null;
  startDate: string | null;
  endDate: string | null;
  description: string | null;
  responsibilities: string[];
  achievements: string[];
  technologies: string[];
  verified: boolean;
  customerEdited: boolean;
  sourcePage: number | null;
  sourceSnippet: string | null;
  method: ExtractionMethod;
}

export interface ResumeEducationItem {
  id: string;
  institution: string | null;
  degree: string | null;
  fieldOfStudy: string | null;
  graduationYear: string | null;
  details: string | null;
  verified: boolean;
  customerEdited: boolean;
  sourcePage: number | null;
  sourceSnippet: string | null;
  method: ExtractionMethod;
}

export interface ResumeProjectItem {
  id: string;
  name: string | null;
  description: string | null;
  technologies: string[];
  responsibilities: string[];
  achievements: string[];
  link: string | null;
  verified: boolean;
  customerEdited: boolean;
  sourcePage: number | null;
  sourceSnippet: string | null;
  method: ExtractionMethod;
}

export interface ResumeCertificationItem {
  id: string;
  name: string | null;
  issuer: string | null;
  issueDate: string | null;
  expirationDate: string | null;
  verified: boolean;
  customerEdited: boolean;
  sourcePage: number | null;
  sourceSnippet: string | null;
  method: ExtractionMethod;
}

export interface ResumeAdditionalInfo {
  spokenLanguages: string[];
  awards: string[];
  publications: string[];
  volunteer: string[];
  otherSections: Array<{
    heading: string;
    content: string;
    sourcePage: number | null;
  }>;
}

export interface ResumeExtractionDiagnostics {
  pageCount: number;
  textBasedPages: number[];
  imageOnlyPages: number[];
  layoutNotes: string[];
  documentType: 'text_pdf' | 'scanned_pdf' | 'mixed_pdf' | 'plain_text' | 'unknown';
}

export interface StructuredResumeData {
  documentId: string | null;
  personal: ResumePersonalInfo;
  summary: ResumeSummaryInfo;
  skills: ResumeCategorizedSkills;
  employment: ResumeEmploymentItem[];
  education: ResumeEducationItem[];
  projects: ResumeProjectItem[];
  certifications: ResumeCertificationItem[];
  additional: ResumeAdditionalInfo;
  totalYearsIdentified: number | null;
  provenance: FieldProvenance[];
  warnings: string[];
  diagnostics: ResumeExtractionDiagnostics;
}

export function createEmptyStructuredResume(documentId: string | null = null): StructuredResumeData {
  return {
    documentId,
    personal: {
      fullName: null,
      email: null,
      phone: null,
      location: null,
      links: [],
    },
    summary: {
      explicitSummary: null,
      explicitHeadline: null,
      aiSuggestedSummary: null,
    },
    skills: {
      technical: [],
      languages: [],
      frameworks: [],
      databases: [],
      tools: [],
      platforms: [],
      domain: [],
      soft: [],
    },
    employment: [],
    education: [],
    projects: [],
    certifications: [],
    additional: {
      spokenLanguages: [],
      awards: [],
      publications: [],
      volunteer: [],
      otherSections: [],
    },
    totalYearsIdentified: null,
    provenance: [],
    warnings: [],
    diagnostics: {
      pageCount: 0,
      textBasedPages: [],
      imageOnlyPages: [],
      layoutNotes: [],
      documentType: 'unknown',
    },
  };
}

export function flattenCategorizedSkills(skills: ResumeCategorizedSkills): string[] {
  const seen = new Set<string>();
  const all = [
    ...skills.technical,
    ...skills.languages,
    ...skills.frameworks,
    ...skills.databases,
    ...skills.tools,
    ...skills.platforms,
    ...skills.domain,
    ...skills.soft,
  ];
  const out: string[] = [];
  for (const s of all) {
    const clean = s.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}
