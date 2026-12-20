import { REGION_SUPPORT_META } from '../data/seedState';
import {
  InterviewRubric,
  MarketRegion,
} from '../types/jobbees';

export function convertInrToRegionAmount(inrAmount: number, region: MarketRegion): number {
  if (inrAmount === 0) return 0;
  const meta = REGION_SUPPORT_META[region];
  const raw = inrAmount * meta.rateFromInr;
  if (region === 'IN') return inrAmount;
  return raw >= 100 ? Math.round(raw / 5) * 5 : Math.round(raw);
}

export function formatRegionPrice(inrAmount: number, region: MarketRegion): string {
  const currency = REGION_SUPPORT_META[region].currency;
  if (inrAmount === 0) return `${currency} 0`;
  const amount = convertInrToRegionAmount(inrAmount, region);
  return `${currency} ${amount.toLocaleString(region === 'IN' ? 'en-IN' : 'en-US')}`;
}

/**
 * Dynamically localizes INR price band labels (e.g. "Pilot band: INR 499–999" or "INR 4,999–9,999")
 * into the active market currency while preserving transparent INR pilot reference clarity.
 */
export function formatPriceBandLabel(band: string, region: MarketRegion): string {
  if (region === 'IN') return band;
  const currency = REGION_SUPPORT_META[region].currency;
  return band.replace(
    /INR\s+([\d,]+)\s*[–-]\s*([\d,]+)/gi,
    (_full, rawMin: string, rawMax: string) => {
      const minInr = Number(rawMin.replace(/,/g, ''));
      const maxInr = Number(rawMax.replace(/,/g, ''));
      if (!Number.isFinite(minInr) || !Number.isFinite(maxInr)) return _full;
      const loc = 'en-US';
      return `${currency} ${convertInrToRegionAmount(minInr, region).toLocaleString(loc)}–${convertInrToRegionAmount(maxInr, region).toLocaleString(loc)}`;
    }
  );
}

const INTERVIEW_STOPWORDS = new Set([
  'with', 'that', 'this', 'from', 'your', 'about', 'into', 'where', 'when', 'what',
  'have', 'been', 'will', 'work', 'role', 'team', 'company', 'walk', 'through',
  'moment', 'challenging', 'conflicting', 'priorities', 'forced', 'concrete', 'relevant',
  'outline', 'approach', 'quality', 'delivery', 'focusing', 'senior', 'lead', 'engineer',
  'staff', 'principal', 'manager', 'system', 'systems', 'technical', 'relevant',
]);

export interface InterviewContext {
  roleTitle?: string;
  company?: string;
  requiredSkills?: string[];
  prompt?: string;
}

/**
 * Honest, deterministic STAR & Role-Keyword Rubric scorer.
 * Evaluates domain-keyword overlap against target job skills/prompt alongside
 * STAR behavioral elements—without claiming generative LLM evaluation or awarding
 * high relevance to off-topic word-stuffed text.
 */
export function evaluateInterviewResponse(
  questionType: 'STAR Behavioral' | 'System & Technical',
  answer: string,
  context: InterviewContext = {}
): InterviewRubric {
  const normalized = answer.toLowerCase();
  const rawTokens = normalized.match(/[a-z0-9+#.]{2,}/g) || [];
  const words = rawTokens.length;
  const uniqueRatio = words > 0 ? new Set(rawTokens).size / words : 0;

  const hasMetrics = /\d+%|\d+\s*ms|\d+x|\d+m\b|\d+k\b|\d+\s*(users|requests|transactions|engineers|days|weeks|services)/i.test(
    answer
  );
  const hasContext = /\b(situation|context|when|during|legacy|outage|incident|bottleneck|latency|migration|deadline|stakeholder|constraint|traffic)\b/i.test(
    answer
  );
  const hasOwnership = /\b(i led|i designed|i architected|i isolated|i built|i resolved|i implemented|i profiled|my role)\b/i.test(
    answer
  );
  const hasTradeoff = /\b(trade-off|tradeoff|because|instead of|chosen|alternative|latency vs|throughput|consistency|idempotency|rollback|cache|queue|index)\b/i.test(
    answer
  );
  const hasOutcome = /\b(result|reduced|improved|stabilized|cut|prevented|delivered|achieved|increased|eliminated)\b/i.test(
    answer
  );

  // Build authentic domain terms from roleTitle, prompt, and matched/required skills
  const contextText = [
    context.roleTitle || '',
    context.company || '',
    context.prompt || '',
    ...(context.requiredSkills || []),
  ]
    .join(' ')
    .toLowerCase();

  const domainTerms = Array.from(
    new Set(
      (contextText.match(/[a-z0-9+#.-]{3,}/g) || []).filter(
        (t) => !INTERVIEW_STOPWORDS.has(t) && !/^\d+$/.test(t)
      )
    )
  ).slice(0, 12);

  const matchedDomainTerms = domainTerms.filter((term) => normalized.includes(term));

  if (words < 12) {
    return {
      clarity: 2,
      relevance: 1,
      completeness: 1,
      strengths: ['Draft started—add full Situation, Action, and measurable Result before grading.'],
      improvements: [
        'Write at least 45–120 concrete words referencing the prompt and target technical skills.',
        domainTerms.length
          ? `Directly address target domain concepts (${domainTerms.slice(0, 4).join(', ')}).`
          : 'Describe the specific system constraint and your personal technical decision.',
      ],
    };
  }

  // Penalize repetitive or low-lexical-diversity filler
  const substantive = uniqueRatio >= 0.48 && words >= 35;

  let clarity = 4;
  if (words >= 40 && words <= 240) clarity += 3;
  else if (words > 240 && words <= 340) clarity += 2;
  else clarity += 1;
  if (substantive) clarity += 2;
  if (hasContext && hasOutcome) clarity += 1;
  clarity = Math.min(10, clarity);

  let relevance = 2;
  if (domainTerms.length > 0) {
    const coverage = matchedDomainTerms.length / Math.min(4, domainTerms.length);
    relevance += Math.round(coverage * 5);
  } else {
    relevance += substantive ? 3 : 1;
  }
  if (hasTradeoff || (questionType === 'STAR Behavioral' && hasContext)) relevance += 2;
  if (hasOwnership && substantive) relevance += 1;
  relevance = Math.min(10, relevance);

  const starHits =
    (hasContext ? 1 : 0) +
    (hasOwnership ? 1 : 0) +
    (hasTradeoff ? 1 : 0) +
    (hasMetrics ? 1 : 0) +
    (hasOutcome ? 1 : 0);
  const completeness = Math.min(10, 2 + Math.round(starHits * 1.4) + (substantive ? 1 : 0));

  const strengths: string[] = [];
  const improvements: string[] = [];

  if (matchedDomainTerms.length > 0) {
    strengths.push(`Addressed target role concepts: ${matchedDomainTerms.slice(0, 4).join(', ')}.`);
  } else if (domainTerms.length > 0) {
    improvements.push(
      `Tie your answer directly to the prompt/role domain (${domainTerms.slice(0, 4).join(', ')}).`
    );
  }

  if (hasOwnership) strengths.push('Clear first-person technical ownership rather than vague group attribution.');
  else improvements.push('Clarify your individual action ("I designed / isolated / benchmarked") apart from team effort.');

  if (hasMetrics) strengths.push('Grounded narrative with quantitative operational bounds.');
  else improvements.push('Include one measurable baseline vs. after-state metric (e.g., p95 latency, error rate, cost).');

  if (hasOutcome) strengths.push('Explicit outcome and operational resolution stated.');
  else {
    improvements.push(
      questionType === 'STAR Behavioral'
        ? 'Close with the measurable Result and what guardrail prevented recurrence.'
        : 'Detail explicit trade-offs, failure modes, and monitoring thresholds.'
    );
  }

  if (words < 45) {
    improvements.push('Expand context slightly (target ~65–140 words for a focused 60–90s interview answer).');
  }

  return {
    clarity,
    relevance,
    completeness,
    strengths: strengths.length ? strengths : ['Baseline structure recorded; deepen role specificity above.'],
    improvements: improvements.length
      ? improvements
      : ['Strong role-specific STAR alignment; rehearse concise delivery pacing aloud.'],
  };
}
