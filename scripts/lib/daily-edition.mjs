import { DAILY_EVENT_POLICY, geographyEvidenceMatches, validateWritingMetadata, isQualifiedLeadRateStory, compareLeadRates } from './editorial.mjs';
import { LlmError } from './llm-client.mjs';
import { canMergeDailyEventItems } from './daily-events.mjs';
import { assertEditorialEvidence } from './editor-evidence.mjs';
import { buildDefaultOutlook, referenceDateForItems } from './release-calendar.mjs';
import { ARCHIVED_RATE_SUMMARY_LEAD, DAILY_FACT_POLICY } from './daily-report-facts.mjs';

export const LEGACY_DAILY_WRITING_POLICY = 'daily-pool-v1';
export const DAILY_WRITING_POLICY = 'daily-pool-v2';
export const SUPPORTED_DAILY_WRITING_POLICIES = new Set([LEGACY_DAILY_WRITING_POLICY, DAILY_WRITING_POLICY]);
export const MANDATORY_LEAD_RATE_DATE = '2026-11-18';
export const DAILY_WRITING_LIMIT = 26;

// A foreign investor's home market does not make a US property foreign. Ask
// for evidence of the subject of the deal when the headline is ambiguous.
const foreignMarket = /\b(?:United Kingdom|U\.?K\.?|London|(?<!New )England|Canada|Toronto|Vancouver|Australia|Sydney|Europe|Paris|Germany|Japan|Singapore|Hong Kong)\b/i;
const usCountry = /\b(?:US|USA|United States)\b|\bU\.S\.(?![A-Za-z])/i;
const foreignCountry = /\b(?:United Kingdom|UK|U\.K\.|Canada|Australia|Germany|Japan|Singapore|Hong Kong)\b/i;
const headquarters = /\b(?:headquarter(?:s|ed)?|based in)\b/i;

function headquartersOverlap(source, match) {
  const spans = [...String(source).matchAll(/\b(?:headquarter(?:s|ed)?\s+(?:in|at)|based\s+in)\s+[^.!?;,]{1,120}/gi)].map(row => {
    const action = row[0].search(/\b(?:acquir\w*|purchas\w*|buys?|sells?|opens?|develop\w*|but|while)\b/i);
    return { start: row.index, end: row.index + (action < 0 ? row[0].length : action) };
  });
  for (const row of String(source).matchAll(/\b[A-Z][A-Za-z'’.-]*(?:\s+[A-Z][A-Za-z'’.-]*){0,3}-based\b/g)) spans.push({ start: row.index, end: row.index + row[0].length });
  if (spans.some(span => match.index < span.end && match.index + match.text.length > span.start)) return true;
  return !spans.length && match.contexts.some(context => headquarters.test(context));
}

export function isDailyUSStory(item, decision, { strictUsScope = true } = {}) {
  if (decision.editorial_protocol !== undefined) {
    assertEditorialEvidence(item, decision, { strictUsScope });
    return decision.market_scope === 'us';
  }
  if (decision.market_scope !== 'us') return false;
  const evidence = decision.market_evidence;
  const ambiguous = foreignMarket.test(item.title) || foreignMarket.test(decision.geo_evidence || '');
  if (!ambiguous && evidence == null) return true;
  if (typeof evidence !== 'string' || !evidence.trim()) return false;
  // A quoted overseas location is a contradiction, not proof of a US asset.
  if (foreignCountry.test(evidence) && !usCountry.test(evidence)) return false;
  const officeOpening = /\b(?:opens?|leases?|develops?|builds?|relocates?)\b.{0,80}\bheadquarters\b/i.test(item.title);
  return [item.title, item.description].some((text, index) =>
    geographyEvidenceMatches(text, evidence).some(match => !headquartersOverlap(text, match) || index === 0 && officeOpening));
}

export function assembleDailyEdition(primary, pool, cards, metadata, { fixedOutlook = null, allowPartial = false, requireSummary = false, requireLeadRate = false, sourceCap = 3, spareSourceCap = sourceCap, spilloverAllowed = false, issueDate = null, windowLower = null, windowUpper = null, dailyFactPolicy, dailyEventPolicy, mayReplace = () => true, onSummaryError } = {}) {
  const byId = new Map(cards.map(item => [item.id, item]));
  const primaryIds = new Set(primary.map(item => item.id));
  const baseSlots = primary.map(item => byId.get(item.id));
  const baseReserves = pool.filter(item => !primaryIds.has(item.id) && byId.has(item.id));
  const effectiveCap = spilloverAllowed ? Math.max(sourceCap, spareSourceCap) : sourceCap;
  const baseFamilyCount = family => !family ? 0 : baseSlots.filter(it => it && it.source_family === family).length;
  const deferred = primary.filter(item => !byId.has(item.id));
  const isQualifiedRate = item => isQualifiedLeadRateStory(item, { upper: windowUpper, requireBody: Object.hasOwn(item || {}, 'description') });
  const compareRates = (a, b) => compareLeadRates(a, b, { lower: windowLower });
  const firstIsMortgageRate = primary.length > 0 && isQualifiedRate(primary[0]);
  const needsRateLead = firstIsMortgageRate || requireLeadRate;

  const completePlan = leadStrategy => {
    const slots = baseSlots.slice();
    const reserves = baseReserves.slice();
    const replacements = [];
    const familyExceptions = [];
    const slotFamilyCount = family => !family ? 0 : slots.filter(it => it && it.source_family === family).length;
    const reserveFor = (index, predicate, deferredIndex = index) => {
      const reserveIndex = reserves.findIndex(reserve => predicate(reserve) && mayReplace(reserve, primary[deferredIndex])
        && (dailyEventPolicy !== DAILY_EVENT_POLICY || !slots.some(story => canMergeDailyEventItems(reserve, story))));
      if (reserveIndex < 0) return null;
      const [reserve] = reserves.splice(reserveIndex, 1);
      const card = byId.get(reserve.id);
      if (card?.rate_reserve_only) {
        const { rate_reserve_only: _promoted, ...promotedCard } = card;
        slots[index] = promotedCard;
      } else {
        slots[index] = card;
      }
      replacements.push({ deferred_id: primary[deferredIndex].id, published_id: reserve.id });
      return reserve;
    };
    let promotedPrimaryRateIdx = -1;
    if (leadStrategy) {
      if (leadStrategy.kind === 'reserve') {
        const chosen = reserveFor(0, reserve => reserve.id === leadStrategy.reserve.id);
        if (!chosen) return null;
        if (leadStrategy.overCap) {
          familyExceptions.push({ id: chosen.id, family: chosen.source_family, reason: 'Mandatory mortgage rate lead reserve replacement' });
        }
      } else if (leadStrategy.kind === 'promote') {
        promotedPrimaryRateIdx = leadStrategy.idx;
        slots[0] = slots[promotedPrimaryRateIdx];
        slots[promotedPrimaryRateIdx] = undefined;
      }
      // Never drop the pinned mortgage rate lead, even under allowPartial degradation;
      // only a validated national mortgage-rate reserve or surviving benchmark may take slots[0].
      if (!slots[0]) return null;
    }
    if (deferred.some(item => item.importance >= 4 && !(firstIsMortgageRate && item.id === primary[0]?.id && slots[0]))) return null;
    for (const match of [
      (reserve, item) => reserve.section === item.section && reserve.tags[0] === item.tags[0],
      (reserve, item) => reserve.section === item.section,
      () => true
    ]) {
      primary.forEach((item, index) => {
        if (!(firstIsMortgageRate && index === 0) && !slots[index]) {
          const target = index === promotedPrimaryRateIdx ? primary[0] : item;
          reserveFor(index, reserve => !reserve.rate_reserve_only
            && (!reserve.source_family || slotFamilyCount(reserve.source_family) < effectiveCap)
            && match(reserve, target), index === promotedPrimaryRateIdx ? 0 : index);
        }
      });
    }
    const items = slots.filter(Boolean);
    if (items.length > 1 && !isQualifiedRate(items[0])) {
      const rateIdx = items.findIndex(it => isQualifiedRate(it) && (it.section || 'national') === 'national');
      if (rateIdx > 0) {
        const [rateItem] = items.splice(rateIdx, 1);
        items.unshift(rateItem);
      }
    }
    if (needsRateLead && (!items.length || !isQualifiedRate(items[0]) || (items[0].section || 'national') !== 'national')) return null;
    const shortfall = primary.length - items.length;
    if (!items.length || primary.some(item => !items.some(kept => kept.section === item.section))) return null;
    if (shortfall && (!allowPartial || shortfall > 3 || items.length < Math.ceil(primary.length * 0.8))) return null;
    return { items, replacements, familyExceptions, shortfall, rank: leadStrategy?.rank ?? 0 };
  };

  let bestPlan = null;
  if (firstIsMortgageRate && !baseSlots[0]) {
    const rateReserves = baseReserves
      .filter(reserve => isQualifiedRate(reserve) && (reserve.section || 'national') === 'national')
      .sort((a, b) => compareRates(a, b)
        || (b.importance || 0) - (a.importance || 0)
        || a.id.localeCompare(b.id));
    const underCapDedicated = rateReserves.filter(r => r.rate_reserve_only && (!r.source_family || baseFamilyCount(r.source_family) < effectiveCap));
    const underCapRegular = rateReserves.filter(r => !r.rate_reserve_only && (!r.source_family || baseFamilyCount(r.source_family) < effectiveCap));
    const overCapRateReserves = rateReserves.filter(r => r.source_family && baseFamilyCount(r.source_family) >= effectiveCap);
    const survivingRates = baseSlots
      .map((card, idx) => ({ card, idx }))
      .filter(({ card, idx }) => idx > 0 && card && isQualifiedRate(card) && (card.section || 'national') === 'national')
      .sort((a, b) => compareRates(a.card, b.card)
        || (b.card.importance || 0) - (a.card.importance || 0)
        || a.card.id.localeCompare(b.card.id));
    const strategies = [
      ...underCapDedicated.map(reserve => ({ kind: 'reserve', reserve, overCap: false, rank: 0 })),
      ...underCapRegular.map(reserve => ({ kind: 'reserve', reserve, overCap: false, rank: 1 })),
      ...survivingRates.map(({ idx }) => ({ kind: 'promote', idx, rank: 2 })),
      ...overCapRateReserves.map(reserve => ({ kind: 'reserve', reserve, overCap: true, rank: 3 }))
    ];
    const plans = strategies.map(completePlan).filter(Boolean).sort((a, b) =>
      a.shortfall - b.shortfall
      || a.familyExceptions.length - b.familyExceptions.length
      || compareRates(a.items[0], b.items[0])
      || a.rank - b.rank
    );
    bestPlan = plans[0] || null;
  } else {
    bestPlan = completePlan(null);
  }
  if (!bestPlan) return null;
  const { items, replacements, familyExceptions, shortfall } = bestPlan;
  const ids = new Set(items.map(item => item.id));
  const onlyArchivedRate = dailyFactPolicy === DAILY_FACT_POLICY && items.length === 1 && items[0].rate_fallback_origin === 'archive';
  const sentences = onlyArchivedRate ? [{ ...ARCHIVED_RATE_SUMMARY_LEAD, item_ids: [items[0].id] }]
    : metadata?.executive_summary?.sentences?.filter(row => row.item_ids.every(id => ids.has(id))) || [];
  let executiveSummary = null;
  let outlookFallback = metadata?.outlook_fallback, summaryError;
  if (sentences.length) {
    const defaultOutlook = fixedOutlook ?? buildDefaultOutlook(referenceDateForItems(items, { issueDate }));
    const candidateOutlook = metadata?.executive_summary?.outlook ? structuredClone(metadata.executive_summary.outlook) : defaultOutlook;
    try {
      executiveSummary = validateWritingMetadata({ executive_summary: { sentences: structuredClone(sentences), outlook: candidateOutlook }, themes: [] }, items, 'daily',
        { requireEnglish: true, fixedEvidence: true, issueDate, fixedOutlook, dailyFactPolicy, dailyEventPolicy }).executive_summary;
    } catch (error) {
      if (!(error instanceof LlmError)) throw error;
      summaryError = error;
      if (metadata?.executive_summary?.outlook) {
        try {
          executiveSummary = validateWritingMetadata({ executive_summary: { sentences: structuredClone(sentences), outlook: defaultOutlook }, themes: [] }, items, 'daily',
            { requireEnglish: true, fixedEvidence: true, issueDate, fixedOutlook, dailyFactPolicy, dailyEventPolicy }).executive_summary;
          outlookFallback = error.message;
        } catch (fallbackError) {
          if (!(fallbackError instanceof LlmError)) throw fallbackError;
          summaryError = fallbackError;
        }
      }
    }
  }
  if (requireSummary && !executiveSummary) {
    if (summaryError) onSummaryError?.(summaryError);
    return null;
  }
  return {
    items,
    executive_summary: executiveSummary,
    themes: [],
    validation_notes: {
      ...(metadata?.summary_shortening ? { summary_shortening: metadata.summary_shortening } : {}),
      ...(outlookFallback ? { outlook_fallback: outlookFallback } : {}),
      discarded_output_ids: []
    },
    writing: {
      planned: primary.length,
      pool_size: pool.length,
      shortfall,
      deferred: deferred.map(item => ({ id: item.id, section: item.section, reason: 'writing_unvalidated' })),
      replacements,
      ...(familyExceptions.length ? { family_exceptions: familyExceptions } : {})
    }
  };
}
