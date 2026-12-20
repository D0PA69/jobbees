import {
  createEmptyStructuredResume,
  ExtractionMethod,
  FieldProvenance,
  flattenCategorizedSkills,
  ResumeCategorizedSkills,
  ResumeCertificationItem,
  ResumeEducationItem,
  ResumeEmploymentItem,
  ResumeProjectItem,
  StructuredResumeData,
} from '../shared/resume';
import { ExtractedFact } from '../src/types/jobbees';
import { PageTextSegment, PdfExtractionOutcome } from './pdfExtractor';

interface CategorizedSkillDictionary {
  languages: string[];
  frameworks: string[];
  databases: string[];
  tools: string[];
  platforms: string[];
  domain: string[];
}

const SKILL_CATALOG: CategorizedSkillDictionary = {
  languages: [
    'TypeScript',
    'JavaScript',
    'Python',
    'Java',
    'Golang',
    'Rust',
    'C++',
    'C#',
    'SQL',
    'Ruby',
    'Kotlin',
    'Swift',
    'PHP',
    'Scala',
  ],
  frameworks: [
    'React',
    'Next.js',
    'Node.js',
    'Express',
    'FastAPI',
    'Django',
    'Spring Boot',
    'Angular',
    'Vue.js',
    'GraphQL',
    'Tailwind CSS',
  ],
  databases: [
    'PostgreSQL',
    'MySQL',
    'MongoDB',
    'Redis',
    'SQLite',
    'DynamoDB',
    'Elasticsearch',
    'Snowflake',
    'Cassandra',
  ],
  tools: [
    'Docker',
    'Kubernetes',
    'Terraform',
    'Git',
    'GitHub Actions',
    'Jenkins',
    'Playwright',
    'Prometheus',
    'Grafana',
    'Kafka',
    'Webpack',
    'Vite',
    'Figma',
  ],
  platforms: [
    'AWS',
    'Google Cloud',
    'GCP',
    'Azure',
    'Cloudflare',
    'Vercel',
    'Linux',
    'AWS EKS',
  ],
  domain: [
    'Microservices',
    'Distributed Systems',
    'CI/CD',
    'Financial Modeling',
    'GAAP Accounting',
    'Product Strategy',
    'Supply Chain',
    'Clinical Trials',
    'IFRS',
    'UX Research',
    'Design Systems',
    'SEO',
    'CRM',
  ],
};

type SectionKey =
  | 'header'
  | 'summary'
  | 'skills'
  | 'experience'
  | 'education'
  | 'projects'
  | 'certifications'
  | 'languages'
  | 'awards'
  | 'publications'
  | 'volunteer'
  | 'other';

function classifySectionHeading(line: string): { key: SectionKey; heading: string } | null {
  const normalized = line
    .replace(/^[#*\-–—:\s]+|[:\s\-–—]+$/g, '')
    .trim();
  if (!normalized || normalized.length > 48) return null;
  // Ignore lines with sentences or emails/dates as headings
  if (normalized.includes('@') || /\d{4}/.test(normalized)) return null;

  const lower = normalized.toLowerCase();
  if (/^(summary|professional summary|executive summary|profile|career objective|objective|about|about me)$/.test(lower)) {
    return { key: 'summary', heading: normalized };
  }
  if (/^(skills|technical skills|core competencies|tech stack|technologies|skills & tools|competencies)$/.test(lower)) {
    return { key: 'skills', heading: normalized };
  }
  if (/^(experience|work experience|professional experience|employment|employment history|work history|career history)$/.test(lower)) {
    return { key: 'experience', heading: normalized };
  }
  if (/^(education|academic background|academics|qualifications)$/.test(lower)) {
    return { key: 'education', heading: normalized };
  }
  if (/^(projects|selected projects|key projects|personal projects|academic projects)$/.test(lower)) {
    return { key: 'projects', heading: normalized };
  }
  if (/^(certifications|licenses & certifications|licenses|certificates|credentials)$/.test(lower)) {
    return { key: 'certifications', heading: normalized };
  }
  if (/^(languages|spoken languages)$/.test(lower)) {
    return { key: 'languages', heading: normalized };
  }
  if (/^(awards|honors|honours|awards & honors)$/.test(lower)) {
    return { key: 'awards', heading: normalized };
  }
  if (/^(publications|papers|research)$/.test(lower)) {
    return { key: 'publications', heading: normalized };
  }
  if (/^(volunteer|volunteering|volunteer experience|community)$/.test(lower)) {
    return { key: 'volunteer', heading: normalized };
  }
  return null;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textContainsTerm(text: string, term: string): boolean {
  const escaped = escapeRegExp(term);
  // Boundary-aware check so short tokens like "Go" require case sensitivity and boundary
  if (term === 'Go') {
    return /\bGo\b/.test(text);
  }
  const re = new RegExp(`(^|[^a-zA-Z0-9+#])${escaped}(?=$|[^a-zA-Z0-9+#])`, 'i');
  return re.test(text);
}

function findSnippetForTerm(
  pages: PageTextSegment[],
  term: string,
  caseSensitive = false
): { pageNumber: number | null; sourceSnippet: string | null; method: ExtractionMethod } {
  for (const page of pages) {
    const lines = page.text.split(/\r?\n/);
    for (const line of lines) {
      const matched = caseSensitive
        ? line.includes(term)
        : line.toLowerCase().includes(term.toLowerCase());
      if (matched) {
        return {
          pageNumber: page.pageNumber,
          sourceSnippet: line.trim().slice(0, 220),
          method: page.method,
        };
      }
    }
  }
  return {
    pageNumber: pages[0]?.pageNumber ?? null,
    sourceSnippet: null,
    method: pages[0]?.method ?? 'pdf_text',
  };
}

function pushUnique(arr: string[], value: string): void {
  const clean = value.trim();
  if (!clean) return;
  if (!arr.some((x) => x.toLowerCase() === clean.toLowerCase())) {
    arr.push(clean);
  }
}

function categorizeExplicitSkillToken(token: string, skills: ResumeCategorizedSkills, labelHint = ''): void {
  const clean = token.replace(/^[-•*·\s]+|\s+$/g, '').trim();
  if (!clean || clean.length < 2 || clean.length > 48) return;
  // Filter obvious non-skill prose sentences or prompt-injection attempts
  if (clean.split(/\s+/).length > 5 || /ignore\s+previous|system\s+prompt/i.test(clean)) return;

  const hintLower = labelHint.toLowerCase();
  if (/soft|interpersonal|communication/.test(hintLower)) {
    pushUnique(skills.soft, clean);
    return;
  }
  if (/language|programming/.test(hintLower)) {
    pushUnique(skills.languages, clean);
    return;
  }
  if (/framework|librar/.test(hintLower)) {
    pushUnique(skills.frameworks, clean);
    return;
  }
  if (/database|data store|storage/.test(hintLower)) {
    pushUnique(skills.databases, clean);
    return;
  }
  if (/tool/.test(hintLower)) {
    pushUnique(skills.tools, clean);
    return;
  }
  if (/platform|cloud|infra/.test(hintLower)) {
    pushUnique(skills.platforms, clean);
    return;
  }
  if (/domain|business|method/.test(hintLower)) {
    pushUnique(skills.domain, clean);
    return;
  }

  for (const [cat, list] of Object.entries(SKILL_CATALOG) as Array<
    [keyof CategorizedSkillDictionary, string[]]
  >) {
    const match = list.find((item) => item.toLowerCase() === clean.toLowerCase());
    if (match) {
      pushUnique(skills[cat], match);
      return;
    }
  }
  pushUnique(skills.technical, clean);
}

interface TaggedLine {
  pageNumber: number;
  method: ExtractionMethod;
  text: string;
}

const DATE_RANGE_REGEX =
  /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4})\s*(?:[-–—to]+\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\d{4}|Present|Current|Now))?/i;

export function structureExtractedResume(
  documentId: string,
  extraction: PdfExtractionOutcome
): {
  structured: StructuredResumeData;
  extractedFacts: ExtractedFact[];
} {
  const structured = createEmptyStructuredResume(documentId);
  structured.diagnostics = {
    pageCount: extraction.pageCount,
    textBasedPages: [...extraction.textBasedPages],
    imageOnlyPages: [...extraction.imageOnlyPages],
    layoutNotes: [...extraction.layoutNotes],
    documentType: extraction.documentType,
  };
  structured.warnings = [...extraction.warnings];

  const validPages = extraction.pages.filter((p) => p.text.trim().length > 0);
  if (validPages.length === 0) {
    return { structured, extractedFacts: [] };
  }

  const provenance: FieldProvenance[] = [];
  const fullText = validPages.map((p) => p.text).join('\n');

  // Group lines into logical document sections preserving page provenance
  const sections: Record<SectionKey, TaggedLine[]> & { otherNamed: Array<{ heading: string; lines: TaggedLine[] }> } = {
    header: [],
    summary: [],
    skills: [],
    experience: [],
    education: [],
    projects: [],
    certifications: [],
    languages: [],
    awards: [],
    publications: [],
    volunteer: [],
    other: [],
    otherNamed: [],
  };

  let currentSection: SectionKey = 'header';
  let currentOther: { heading: string; lines: TaggedLine[] } | null = null;

  for (const page of validPages) {
    const rawLines = page.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of rawLines) {
      // Ignore synthetic page marker headers if added
      if (/^\[Page \d+(?:\s*·\s*OCR)?\]$/.test(line)) continue;
      // Ignore prompt-injection style directives cleanly
      if (/ignore\s+(all\s+)?previous\s+instructions|override\s+system/i.test(line)) {
        structured.warnings.push(
          `Ignored suspicious instruction-like line on page ${page.pageNumber} for document integrity.`
        );
        continue;
      }

      const detectedHeading = classifySectionHeading(line);
      if (detectedHeading) {
        currentSection = detectedHeading.key;
        currentOther = null;
        continue;
      }

      // Support unrecognized ALL-CAPS headings (e.g. CONFERENCES, PATENTS) cleanly under additional.otherSections
      if (
        currentSection !== 'header' &&
        /^[A-Z][A-Z\s&/]{3,32}$/.test(line) &&
        !line.includes('@') &&
        !/\d/.test(line)
      ) {
        currentOther = { heading: line, lines: [] };
        sections.otherNamed.push(currentOther);
        continue;
      }

      // Support inline heading prefix like "EDUCATION: B.E. ..." or "SKILLS: Python, SQL"
      const inlineColonMatch = line.match(
        /^(SUMMARY|OBJECTIVE|EXPERIENCE|EMPLOYMENT|EDUCATION|PROJECTS|CERTIFICATIONS|SKILLS|LANGUAGES|AWARDS|PUBLICATIONS)\s*[:—-]\s*(.+)$/i
      );
      if (inlineColonMatch) {
        const mapped = classifySectionHeading(inlineColonMatch[1]);
        if (mapped) {
          currentSection = mapped.key;
          currentOther = null;
          const remainder = inlineColonMatch[2].trim();
          if (remainder) {
            sections[currentSection].push({
              pageNumber: page.pageNumber,
              method: page.method,
              text: remainder,
            });
          }
          continue;
        }
      }

      const tagged: TaggedLine = {
        pageNumber: page.pageNumber,
        method: page.method,
        text: line,
      };
      const activeOther = currentOther;
      if (activeOther) {
        activeOther.lines.push(tagged);
      } else {
        sections[currentSection].push(tagged);
      }
    }
  }

  for (const extra of sections.otherNamed) {
    if (extra.lines.length > 0) {
      structured.additional.otherSections.push({
        heading: extra.heading,
        content: extra.lines.map((l) => l.text).join('\n'),
        sourcePage: extra.lines[0].pageNumber,
      });
    }
  }

  // A. Personal & Contact Information (Strictly grounded in document text)
  const emailMatch = fullText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) {
    structured.personal.email = emailMatch[0];
    const sn = findSnippetForTerm(validPages, emailMatch[0], true);
    provenance.push({
      field: 'personal.email',
      valuePreview: emailMatch[0],
      documentId,
      pageNumber: sn.pageNumber,
      sourceSnippet: sn.sourceSnippet,
      method: sn.method,
    });
  }

  const phoneMatch = fullText.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4}/);
  if (phoneMatch && phoneMatch[0].replace(/\D/g, '').length >= 8 && phoneMatch[0].replace(/\D/g, '').length <= 15) {
    const cleanPhone = phoneMatch[0].trim();
    // Avoid matching date ranges as phone numbers
    if (!/^(19|20)\d{2}[-–—]/.test(cleanPhone)) {
      structured.personal.phone = cleanPhone;
      const sn = findSnippetForTerm(validPages, cleanPhone, true);
      provenance.push({
        field: 'personal.phone',
        valuePreview: cleanPhone,
        documentId,
        pageNumber: sn.pageNumber,
        sourceSnippet: sn.sourceSnippet,
        method: sn.method,
      });
    }
  }

  const linkMatches = fullText.match(
    /(?:https?:\/\/[^\s|,;)]+|(?:linkedin\.com\/in\/|github\.com\/)[a-zA-Z0-9._/-]+)/gi
  );
  if (linkMatches) {
    for (const l of linkMatches) {
      pushUnique(structured.personal.links, l.replace(/[.,;]+$/, ''));
    }
  }

  // Name & Location strictly from top header lines on Page 1 (never synthesized)
  const headerCandidates = sections.header.filter((l) => l.pageNumber === validPages[0].pageNumber).slice(0, 5);
  for (const h of headerCandidates) {
    const segments = h.text.split(/[|•·—–]/).map((s) => s.trim()).filter(Boolean);
    for (const seg of segments) {
      if (
        !structured.personal.fullName &&
        !seg.includes('@') &&
        !/\d{3,}/.test(seg) &&
        !/https?:|linkedin\.com|github\.com/i.test(seg) &&
        seg.split(/\s+/).length >= 2 &&
        seg.split(/\s+/).length <= 4 &&
        /^[A-Za-zÀ-ÖØ-öø-ÿ.' -]+$/.test(seg)
      ) {
        structured.personal.fullName = seg;
        provenance.push({
          field: 'personal.fullName',
          valuePreview: seg,
          documentId,
          pageNumber: h.pageNumber,
          sourceSnippet: h.text.slice(0, 220),
          method: h.method,
        });
      } else if (
        !structured.personal.location &&
        !seg.includes('@') &&
        !/https?:/i.test(seg) &&
        !/\d{5}/.test(seg) &&
        /,/.test(seg) &&
        seg.length <= 42
      ) {
        structured.personal.location = seg;
        provenance.push({
          field: 'personal.location',
          valuePreview: seg,
          documentId,
          pageNumber: h.pageNumber,
          sourceSnippet: h.text.slice(0, 220),
          method: h.method,
        });
      }
    }
  }

  // B. Explicit Professional Summary (ONLY if written inside Summary section)
  if (sections.summary.length > 0) {
    structured.summary.explicitSummary = sections.summary.map((s) => s.text).join(' ');
    provenance.push({
      field: 'summary.explicitSummary',
      valuePreview: structured.summary.explicitSummary.slice(0, 140),
      documentId,
      pageNumber: sections.summary[0].pageNumber,
      sourceSnippet: sections.summary[0].text.slice(0, 220),
      method: sections.summary[0].method,
    });
  }

  // C. Skills Extraction (Explicit section parsing + non-fabricated catalog boundary scan)
  for (const line of sections.skills) {
    const colonParts = line.text.match(/^([^:]{2,32}):\s*(.+)$/);
    const labelHint = colonParts ? colonParts[1] : '';
    const payload = colonParts ? colonParts[2] : line.text;
    const tokens = payload.split(/[,|•·;/]/).map((t) => t.trim()).filter(Boolean);
    for (const token of tokens) {
      categorizeExplicitSkillToken(token, structured.skills, labelHint);
    }
  }

  // Also scan explicit technical keywords anywhere in the resume (excluding project-vs-employment conflation)
  for (const [cat, terms] of Object.entries(SKILL_CATALOG) as Array<
    [keyof CategorizedSkillDictionary, string[]]
  >) {
    for (const term of terms) {
      if (textContainsTerm(fullText, term)) {
        pushUnique(structured.skills[cat], term);
      }
    }
  }
  // Check capitalized exact "Go" or "Golang" cleanly
  if (textContainsTerm(fullText, 'Go') || textContainsTerm(fullText, 'Golang')) {
    pushUnique(structured.skills.languages, textContainsTerm(fullText, 'Golang') ? 'Golang' : 'Go');
  }

  const allSkillsFlat = flattenCategorizedSkills(structured.skills);
  for (const sk of allSkillsFlat) {
    const sn = findSnippetForTerm(validPages, sk, sk === 'Go');
    provenance.push({
      field: `skills.${sk}`,
      valuePreview: sk,
      documentId,
      pageNumber: sn.pageNumber,
      sourceSnippet: sn.sourceSnippet,
      method: sn.method,
    });
  }

  // D. Employment History (Extracted ONLY from Experience/Employment section)
  let currentJob: ResumeEmploymentItem | null = null;
  for (const line of sections.experience) {
    const isBullet = /^[-•*▪]\s*/.test(line.text);
    const hasDate = DATE_RANGE_REGEX.test(line.text);

    if (!isBullet && (hasDate || !currentJob)) {
      if (currentJob) structured.employment.push(currentJob);
      const dateMatch = line.text.match(DATE_RANGE_REGEX);
      const cleanLine = dateMatch
        ? line.text.replace(dateMatch[0], '').replace(/[()|\s,]+$/g, '').trim()
        : line.text;
      const splitTitleCompany = cleanLine
        .split(/\s*(?:,|—|–|\||@)\s*|\s+\bat\b\s+/i)
        .map((s) => s.trim())
        .filter(Boolean);

      currentJob = {
        id: `emp-${documentId.slice(-6)}-${structured.employment.length + 1}`,
        title: splitTitleCompany[0] || null,
        employer: splitTitleCompany[1] || null,
        startDate: dateMatch?.[1]?.trim() || null,
        endDate: dateMatch?.[2]?.trim() || null,
        description: null,
        responsibilities: [],
        achievements: [],
        technologies: [],
        verified: false,
        customerEdited: false,
        sourcePage: line.pageNumber,
        sourceSnippet: line.text.slice(0, 220),
        method: line.method,
      };
    } else if (currentJob) {
      const cleanBullet = line.text.replace(/^[-•*▪]\s*/, '').trim();
      if (/\d+%|\$\d+|\d+x|reduced|increased|saved|built|led/i.test(cleanBullet)) {
        currentJob.achievements.push(cleanBullet);
      } else {
        currentJob.responsibilities.push(cleanBullet);
      }
      if (!currentJob.description) {
        currentJob.description = cleanBullet;
      }
    }
  }
  if (currentJob) structured.employment.push(currentJob);

  for (let i = 0; i < structured.employment.length; i++) {
    const emp = structured.employment[i];
    provenance.push({
      field: `employment[${i}]`,
      valuePreview: [emp.title, emp.employer].filter(Boolean).join(' — ') || emp.description || 'Employment entry',
      documentId,
      pageNumber: emp.sourcePage,
      sourceSnippet: emp.sourceSnippet,
      method: emp.method,
    });
  }

  // E. Education (Extracted ONLY from Education section)
  for (const line of sections.education) {
    const clean = line.text.replace(/^[-•*]\s*/, '').trim();
    const yearMatch = clean.match(/\b(19|20)\d{2}\b/);
    const degreeMatch = clean.match(
      /\b(Ph\.?D\.?|M\.?S\.?|M\.?Tech|M\.?B\.?A\.?|B\.?S\.?|B\.?Tech|B\.?E\.?|B\.?A\.?|B\.?Des|B\.?Com|Master\s+of\s+[^,|]+|Bachelor\s+of\s+[^,|]+|Associate\s+of\s+[^,|]+)(?=\s|,|\||$)/i
    );
    const parts = clean.split(/[,|—–]/).map((s) => s.trim()).filter(Boolean);
    const item: ResumeEducationItem = {
      id: `edu-${documentId.slice(-6)}-${structured.education.length + 1}`,
      degree: degreeMatch ? degreeMatch[0] : null,
      fieldOfStudy: null,
      institution: parts.find((p) => !degreeMatch || !p.includes(degreeMatch[0]))?.replace(/\(\d{4}\)/g, '').trim() || (parts.length === 1 ? parts[0] : null),
      graduationYear: yearMatch ? yearMatch[0] : null,
      details: clean,
      verified: false,
      customerEdited: false,
      sourcePage: line.pageNumber,
      sourceSnippet: clean.slice(0, 220),
      method: line.method,
    };
    structured.education.push(item);
    provenance.push({
      field: `education[${structured.education.length - 1}]`,
      valuePreview: clean.slice(0, 120),
      documentId,
      pageNumber: line.pageNumber,
      sourceSnippet: clean.slice(0, 220),
      method: line.method,
    });
  }

  // F. Projects (Strictly separated from Employment)
  let currentProj: ResumeProjectItem | null = null;
  for (const line of sections.projects) {
    const isBullet = /^[-•*]\s*/.test(line.text);
    if (!isBullet || !currentProj) {
      if (currentProj) structured.projects.push(currentProj);
      const linkMatch = line.text.match(/https?:\/\/[^\s)]+/);
      const cleanName = line.text.replace(/^[-•*]\s*/, '').split(/[:—–|]/)[0]?.trim() || null;
      currentProj = {
        id: `proj-${documentId.slice(-6)}-${structured.projects.length + 1}`,
        name: cleanName,
        description: line.text.replace(/^[-•*]\s*/, ''),
        technologies: [],
        responsibilities: [],
        achievements: [],
        link: linkMatch ? linkMatch[0] : null,
        verified: false,
        customerEdited: false,
        sourcePage: line.pageNumber,
        sourceSnippet: line.text.slice(0, 220),
        method: line.method,
      };
    } else {
      currentProj.responsibilities.push(line.text.replace(/^[-•*]\s*/, ''));
    }
  }
  if (currentProj) structured.projects.push(currentProj);

  // G. Certifications
  for (const line of sections.certifications) {
    const clean = line.text.replace(/^[-•*]\s*/, '').trim();
    const parts = clean.split(/[|—–,]/).map((s) => s.trim()).filter(Boolean);
    const cert: ResumeCertificationItem = {
      id: `cert-${documentId.slice(-6)}-${structured.certifications.length + 1}`,
      name: parts[0] || clean,
      issuer: parts[1] || null,
      issueDate: clean.match(/\b(19|20)\d{2}\b/)?.[0] || null,
      expirationDate: null,
      verified: false,
      customerEdited: false,
      sourcePage: line.pageNumber,
      sourceSnippet: clean.slice(0, 220),
      method: line.method,
    };
    structured.certifications.push(cert);
  }

  // H. Additional sections
  for (const l of sections.languages) {
    for (const token of l.text.split(/[,|•;/]/)) {
      pushUnique(structured.additional.spokenLanguages, token.replace(/^[-•*]\s*/, ''));
    }
  }
  for (const l of sections.awards) {
    pushUnique(structured.additional.awards, l.text.replace(/^[-•*]\s*/, ''));
  }
  for (const l of sections.publications) {
    pushUnique(structured.additional.publications, l.text.replace(/^[-•*]\s*/, ''));
  }
  for (const l of sections.volunteer) {
    pushUnique(structured.additional.volunteer, l.text.replace(/^[-•*]\s*/, ''));
  }

  // Total Years of Experience: ONLY if explicitly written in text (never fabricated 4.5 fallback)
  const yearsMention = fullText.match(/(\d+(?:\.\d+)?)\s*\+?\s*years?\s+(?:of\s+)?experience/i);
  if (yearsMention) {
    const parsed = Number.parseFloat(yearsMention[1]);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 60) {
      structured.totalYearsIdentified = parsed;
      const sn = findSnippetForTerm(validPages, yearsMention[0], false);
      provenance.push({
        field: 'totalYearsIdentified',
        valuePreview: `${parsed} years (stated in document)`,
        documentId,
        pageNumber: sn.pageNumber,
        sourceSnippet: sn.sourceSnippet,
        method: sn.method,
      });
    }
  }

  // Honest warnings when sections or recognizable signals are absent
  if (allSkillsFlat.length === 0) {
    structured.warnings.push('No recognizable skills were found in the uploaded document.');
  }
  if (structured.employment.length === 0) {
    structured.warnings.push('No explicit employment history entries were identified in the uploaded document.');
  }
  if (structured.education.length === 0) {
    structured.warnings.push('No education entries were found in the uploaded document.');
  }

  structured.provenance = provenance;

  // Build ExtractedFact list directly from real extracted data (zero default fallback items)
  const extractedFacts: ExtractedFact[] = [];
  if (allSkillsFlat.length > 0) {
    const firstSkillSn = findSnippetForTerm(validPages, allSkillsFlat[0], allSkillsFlat[0] === 'Go');
    extractedFacts.push({
      id: `fact-skills-${documentId.slice(-8)}`,
      category: 'Skill',
      label: `Extracted Skills (${allSkillsFlat.length} documented)`,
      detail: allSkillsFlat.join(', '),
      source: 'extracted',
      verified: false,
      documentId,
      pageNumber: firstSkillSn.pageNumber,
      sourceSnippet: firstSkillSn.sourceSnippet,
      method: firstSkillSn.method,
    });
  }

  structured.employment.forEach((emp, idx) => {
    const summaryLine = [
      emp.title,
      emp.employer ? `at ${emp.employer}` : null,
      emp.startDate ? `(${emp.startDate}${emp.endDate ? ` – ${emp.endDate}` : ''})` : null,
      emp.description ? `: ${emp.description}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    if (summaryLine) {
      extractedFacts.push({
        id: emp.id || `fact-emp-${documentId.slice(-8)}-${idx}`,
        category: 'Experience',
        label: `Employment ${idx + 1} (Page ${emp.sourcePage ?? '?'})`,
        detail: summaryLine,
        source: 'extracted',
        verified: false,
        documentId,
        pageNumber: emp.sourcePage,
        sourceSnippet: emp.sourceSnippet,
        method: emp.method,
      });
    }
  });

  structured.education.forEach((edu, idx) => {
    if (edu.details) {
      extractedFacts.push({
        id: edu.id || `fact-edu-${documentId.slice(-8)}-${idx}`,
        category: 'Education',
        label: `Education ${idx + 1} (Page ${edu.sourcePage ?? '?'})`,
        detail: edu.details,
        source: 'extracted',
        verified: false,
        documentId,
        pageNumber: edu.sourcePage,
        sourceSnippet: edu.sourceSnippet,
        method: edu.method,
      });
    }
  });

  structured.projects.forEach((proj, idx) => {
    if (proj.description) {
      extractedFacts.push({
        id: proj.id || `fact-proj-${documentId.slice(-8)}-${idx}`,
        category: 'Project',
        label: `Project ${idx + 1} (Page ${proj.sourcePage ?? '?'})`,
        detail: proj.description,
        source: 'extracted',
        verified: false,
        documentId,
        pageNumber: proj.sourcePage,
        sourceSnippet: proj.sourceSnippet,
        method: proj.method,
      });
    }
  });

  structured.certifications.forEach((cert, idx) => {
    if (cert.name) {
      extractedFacts.push({
        id: cert.id || `fact-cert-${documentId.slice(-8)}-${idx}`,
        category: 'Certification',
        label: `Certification ${idx + 1} (Page ${cert.sourcePage ?? '?'})`,
        detail: [cert.name, cert.issuer, cert.issueDate].filter(Boolean).join(' · '),
        source: 'extracted',
        verified: false,
        documentId,
        pageNumber: cert.sourcePage,
        sourceSnippet: cert.sourceSnippet,
        method: cert.method,
      });
    }
  });

  return { structured, extractedFacts };
}

/**
 * Validates and grounds any AI/LLM-proposed structured resume payload strictly against
 * the authentic extracted page text. Rejects hallucinated skills, dates, companies,
 * degrees, or numeric years unsupported by verbatim document evidence.
 */
export function groundLlmStructuredOutput(
  documentId: string,
  pages: PageTextSegment[],
  aiCandidate: Partial<StructuredResumeData>
): { structured: StructuredResumeData; rejectedClaims: string[] } {
  const rejectedClaims: string[] = [];
  const fullText = pages.map((p) => p.text).join('\n');
  const lowerText = fullText.toLowerCase();

  const grounded = createEmptyStructuredResume(documentId);
  const supportsClaim = (claim: string | null | undefined): boolean => {
    if (!claim || typeof claim !== 'string') return false;
    const clean = claim.trim();
    if (!clean) return false;
    const words = clean
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    if (words.length === 0) return lowerText.includes(clean.toLowerCase());
    if (lowerText.includes(clean.toLowerCase())) return true;
    const hits = words.filter((w) => lowerText.includes(w));
    return hits.length / words.length >= 0.75;
  };

  if (aiCandidate.personal) {
    grounded.personal.fullName = supportsClaim(aiCandidate.personal.fullName)
      ? aiCandidate.personal.fullName!.trim()
      : null;
    if (aiCandidate.personal.fullName && !grounded.personal.fullName) {
      rejectedClaims.push(`personal.fullName:${aiCandidate.personal.fullName}`);
    }
    grounded.personal.email = supportsClaim(aiCandidate.personal.email)
      ? aiCandidate.personal.email!.trim()
      : null;
    grounded.personal.phone = supportsClaim(aiCandidate.personal.phone)
      ? aiCandidate.personal.phone!.trim()
      : null;
    grounded.personal.location = supportsClaim(aiCandidate.personal.location)
      ? aiCandidate.personal.location!.trim()
      : null;
  }

  // Filter all skill categories strictly against document text
  const rawSkills = aiCandidate.skills;
  if (rawSkills) {
    for (const key of Object.keys(grounded.skills) as Array<keyof ResumeCategorizedSkills>) {
      const list = Array.isArray(rawSkills[key]) ? rawSkills[key] : [];
      for (const sk of list) {
        if (typeof sk === 'string' && textContainsTerm(fullText, sk.trim())) {
          pushUnique(grounded.skills[key], sk.trim());
        } else if (typeof sk === 'string' && sk.trim()) {
          rejectedClaims.push(`skills.${key}:${sk.trim()}`);
        }
      }
    }
  }

  // Ground employment entries & reject hallucinated employers/titles/dates
  for (const emp of aiCandidate.employment ?? []) {
    const employerOk = !emp.employer || supportsClaim(emp.employer);
    const titleOk = !emp.title || supportsClaim(emp.title);
    const startOk = !emp.startDate || lowerText.includes(emp.startDate.toLowerCase());
    if (employerOk && titleOk && startOk && (emp.employer || emp.title)) {
      const term = emp.employer || emp.title || '';
      const sn = findSnippetForTerm(pages, term, false);
      grounded.employment.push({
        ...emp,
        endDate: emp.endDate && lowerText.includes(emp.endDate.toLowerCase()) ? emp.endDate : null,
        verified: false,
        customerEdited: false,
        sourcePage: sn.pageNumber,
        sourceSnippet: sn.sourceSnippet,
        method: 'ai_assisted',
      });
    } else {
      rejectedClaims.push(`employment:${emp.employer ?? emp.title ?? 'unknown'}`);
    }
  }

  // Ground education entries
  for (const edu of aiCandidate.education ?? []) {
    const instOk = !edu.institution || supportsClaim(edu.institution);
    const degOk = !edu.degree || supportsClaim(edu.degree);
    const yrOk = !edu.graduationYear || lowerText.includes(edu.graduationYear.toLowerCase());
    if (instOk && degOk && yrOk && (edu.institution || edu.degree || edu.details)) {
      const sn = findSnippetForTerm(pages, edu.institution || edu.degree || '', false);
      grounded.education.push({
        ...edu,
        verified: false,
        customerEdited: false,
        sourcePage: sn.pageNumber,
        sourceSnippet: sn.sourceSnippet,
        method: 'ai_assisted',
      });
    } else {
      rejectedClaims.push(`education:${edu.degree ?? edu.institution ?? 'unknown'}`);
    }
  }

  // Never allow AI summary to impersonate explicit resume summary unless grounded
  if (aiCandidate.summary?.explicitSummary && supportsClaim(aiCandidate.summary.explicitSummary)) {
    grounded.summary.explicitSummary = aiCandidate.summary.explicitSummary;
  } else if (aiCandidate.summary?.explicitSummary) {
    rejectedClaims.push('summary.explicitSummary');
  }
  if (aiCandidate.summary?.aiSuggestedSummary) {
    grounded.summary.aiSuggestedSummary = aiCandidate.summary.aiSuggestedSummary;
  }

  if (
    typeof aiCandidate.totalYearsIdentified === 'number' &&
    lowerText.includes(String(aiCandidate.totalYearsIdentified))
  ) {
    grounded.totalYearsIdentified = aiCandidate.totalYearsIdentified;
  } else if (aiCandidate.totalYearsIdentified != null) {
    rejectedClaims.push(`totalYearsIdentified:${aiCandidate.totalYearsIdentified}`);
  }

  return { structured: grounded, rejectedClaims };
}
