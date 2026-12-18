import { SECTIONS } from './news-core.mjs';
import { assertMarketSnapshot } from './market-snapshot.mjs';
import { DAILY_CARD_POLICY, DAILY_EVENT_POLICY, makeMarketPlan, withMarketCards } from '../../public/daily-cards.mjs';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { validateWriting, routeSection, isMortgageRateStory, isFreshLeadRate, isBenchmarkRateStory, isQualifiedLeadRateStory, isStandaloneRateQuote } from './editorial.mjs';
import { DAILY_WRITING_POLICY, SUPPORTED_DAILY_WRITING_POLICIES, isDailyUSStory } from './daily-edition.mjs';
import { SUPPORTED_EDITORIAL_PROTOCOLS, assertEditorialEvidence, contradictsUsScope } from './editor-evidence.mjs';
import { DAILY_FACT_POLICY, assertDailyFactPolicy } from './daily-report-facts.mjs';
import { assertDailyEventReleaseEvidence, assertDailyEvents } from './daily-events.mjs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function periodKey(kind, window) { return kind === 'daily' ? window.date : kind === 'weekly' ? window.periodStart : window.label; }
export function assertExpectedIssue(kind, window, env = {}) {
  if ((env.EXPECTED_PERIOD && env.EXPECTED_PERIOD !== periodKey(kind, window)) || (env.EXPECTED_CUTOFF && Number(env.EXPECTED_CUTOFF) !== window.upper)) throw new Error('Requested issue is no longer the current publish period');
}

function isLegacyMortgageRateStory(item) {
  if (!item) return false;
  if (item.rate_benchmark === true || item.source_id === 'mnd-rates' || item.source_id === 'freddie-pmms') return true;
  return /\b(?:mortgage\s+rates?|30[-\s]?year\s+(?:fixed\s+)?(?:mortgage|rate)|15[-\s]?year\s+(?:fixed\s+)?(?:mortgage|rate)|primary\s+mortgage\s+market\s+survey|\bpmms\b|refinance\s+rates?)\b/i.test(String(item.title || ''));
}

export function assertDailyLeadRate(issue) {
  if (!issue || (issue.kind || 'daily') !== 'daily') return;
  const fixedEvidence = SUPPORTED_DAILY_WRITING_POLICIES.has(issue.writing_policy);
  const mandatoryLeadRate = issue.writing_policy === DAILY_WRITING_POLICY || issue.date > '2026-11-30';
  if (!fixedEvidence && !mandatoryLeadRate) return;
  const enforcesLegacyPin = issue.date > '2026-11-18' || (issue.date === '2026-11-18' && (Number(issue.edition?.revision) > 1 || Boolean(issue._diagnostics?.review) || Boolean(issue._diagnostics?.rate_pin) || Boolean(issue.executive_summary?.outlook)));
  const lead = Array.isArray(issue.items) ? issue.items[0] : null;
  if (mandatoryLeadRate) {
    const hasLeadRate = Boolean(lead && isMortgageRateStory(lead) && lead.section === 'national');
    const hasAnyNationalRate = Array.isArray(issue.items) && issue.items.some(it => isMortgageRateStory(it) && it.section === 'national');
    if (!hasLeadRate) {
      throw new Error(hasAnyNationalRate
        ? 'Daily issue must place the latest mortgage rate story first'
        : 'Daily issue must place the latest mortgage rate story first (no verified national mortgage rate story)');
    }
    if (!isFreshLeadRate(lead, issue.window?.upper)) {
      throw new Error('Daily issue lead mortgage rate story exceeds 10-day freshness limit');
    }
    if ((lead.market_scope !== undefined && lead.market_scope !== 'us') || contradictsUsScope({ title: lead.title, evidence: lead.market_evidence || lead.description || '', anchor: lead.geo_evidence ?? null })) {
      throw new Error('Daily issue lead mortgage rate story contradicts US market scope');
    }
    if (!isQualifiedLeadRateStory(lead.editorial_protocol ? lead : { ...lead, editorial_protocol: 'evidence-refs-v2' }, { upper: issue.window?.upper, requireBody: true })) {
      throw new Error(isBenchmarkRateStory(lead)
        ? 'Daily issue lead mortgage rate story lacks verified observed US rate evidence'
        : 'Daily issue non-benchmark lead mortgage rate story lacks explicit US market subject evidence');
    }
    return;
  }
  const hasLegacyLeadRate = Boolean(lead && isLegacyMortgageRateStory(lead) && lead.section === 'national');
  const hasAnyLegacyNationalRate = Array.isArray(issue.items) && issue.items.some(it => isLegacyMortgageRateStory(it) && it.section === 'national');
  if (enforcesLegacyPin && hasAnyLegacyNationalRate && !hasLegacyLeadRate) {
    throw new Error('Daily issue must place the latest mortgage rate story first');
  }
}

function validateDailyCards(issue, frozen, eventPlan) {
  if (frozen && frozen.daily_card_policy !== issue.daily_card_policy) throw new Error('Frozen daily card policy mismatch');
  if (frozen && frozen.daily_event_policy !== issue.daily_event_policy) throw new Error('Frozen daily event policy mismatch');
  if (issue.daily_event_policy !== undefined &&
      (issue.daily_event_policy !== DAILY_EVENT_POLICY || issue.daily_card_policy !== DAILY_CARD_POLICY)) {
    throw new Error('Unsupported daily event policy');
  }
  if (issue.daily_event_policy === undefined && (issue.market_overflow_ids !== undefined ||
      issue._diagnostics?.daily_event_market_cards !== undefined ||
      issue.items.some(item => Object.hasOwn(item, 'daily_event') || Object.hasOwn(item, 'event_market_ids') || Object.hasOwn(item, 'source_refs')))) {
    throw new Error('Missing daily event policy');
  }
  if (issue.daily_card_policy === undefined) {
    if (issue.items.some(it => 'market_ids' in it || 'rate_quote' in it || 'rate_release' in it)) throw new Error('Missing daily card policy');
    return issue.items;
  }
  if (issue.daily_card_policy !== DAILY_CARD_POLICY || issue.kind !== 'daily' || issue.editorial_schema !== 2 || !issue.editorial_protocol) {
    throw new Error('Unsupported daily card policy');
  }
  const stories = issue.items.filter(it => !Object.hasOwn(it, 'market_ids'));
  if (!stories.length || stories.slice(1).some(isStandaloneRateQuote) || stories.some(it => it.rate_reserve_only)) {
    throw new Error('Daily mortgage quote must appear only in the lead');
  }
  if (issue.daily_event_policy) {
    const order = new Map(SECTIONS.map((section, index) => [section.id, index]));
    if (issue.items.some((item, index) => !order.has(item.section) ||
        index > 0 && order.get(item.section) < order.get(issue.items[index - 1].section))) {
      throw new Error('Daily event cards are outside the issue section order');
    }
    const cardIds = issue._diagnostics?.daily_event_market_cards;
    if (!Array.isArray(cardIds) || new Set(cardIds).size !== cardIds.length || cardIds.length > 3 ||
        cardIds.some(id => typeof id !== 'string' || !id.startsWith('market-')) ||
        eventPlan && !isDeepStrictEqual(cardIds, eventPlan.cardIds)) throw new Error('Invalid standalone daily event card plan');
    assertDailyEvents(issue, { events: eventPlan?.events, hardData: frozen?.market?.hard_data, cardIds: eventPlan?.cardIds });
    if (frozen) {
      // A final card can use evidence only from the immutable prepared input.
      if (!Array.isArray(frozen.items)) throw new Error('Missing prepared daily event evidence');
      const candidates = new Map(frozen.items.map(item => [item.id, item]));
      for (const { daily_event: event } of stories) {
        assertDailyEventReleaseEvidence(event, candidates);
        for (const source of event.sources) {
          const candidate = candidates.get(source.id);
          if (!candidate || source.source_id !== candidate.source_id || source.link !== candidate.link ||
              source.title !== candidate.title || source.published_at !== candidate.published_at ||
              source.source_family !== (candidate.source_family || candidate.source_id) ||
              source.source_name !== (candidate.source_name || candidate.source_id) ||
              !candidate.description?.includes(source.evidence)) throw new Error('Daily event source differs from prepared evidence');
        }
      }
    }
    return stories;
  }
  const plan = makeMarketPlan(issue.hard_data);
  const covered = plan.cards.flatMap(card => card.market_ids).length + plan.pmms.length;
  if (covered !== (issue.hard_data?.length || 0) || !isDeepStrictEqual(issue.items, withMarketCards(stories, plan, issue.window))) {
    throw new Error('Daily cards do not match the frozen releases and rate evidence');
  }
  return stories;
}

export function validateIssue(issue, { kind = issue?.kind || 'daily', upper, period, frozenMarket, frozenDailyFacts, frozenEventPlan } = {}) {
  if (!issue || issue.schema_version !== 2 || !['complete', 'degraded'].includes(issue.publication_status)) throw new Error('Invalid published issue status');
  if ((issue.kind || 'daily') !== kind || !['daily', 'weekly', 'monthly'].includes(kind)) throw new Error('Issue kind mismatch');
  if (!Number.isFinite(issue.window?.lower) || !Number.isFinite(issue.window?.upper) || issue.window.lower >= issue.window.upper) throw new Error('Invalid issue window');
  if (upper !== undefined && issue.window.upper !== upper) throw new Error('Issue cutoff mismatch');
  const label = kind === 'daily' ? issue.date : kind === 'weekly' ? issue.period_start : issue.period_label;
  if (!label || periodKey(kind, issue.window) !== label || (period !== undefined && label !== period)) throw new Error('Issue period mismatch');
  if (!Array.isArray(issue.items) || !issue.items.length || issue.items.some(x => typeof x?.id !== 'string') || new Set(issue.items.map(x => x.id)).size !== issue.items.length) throw new Error('Invalid issue cards');
  if (issue.items.some(it => !Number.isFinite(it.published_at) || it.published_at >= issue.window.upper)) throw new Error('Invalid card publication date');
  if (issue.editorial_schema !== undefined && issue.editorial_schema !== 2) throw new Error('Unsupported editorial schema');
  if (issue.editorial_schema === 2 && issue.items.some(it => typeof it.capital_focus !== 'boolean' || it.section !== routeSection(it))) throw new Error('Script section mismatch');
  if (kind === 'daily' && issue.date > '2026-11-30') {
    if (issue.editorial_schema !== 2 || issue.writing_policy !== DAILY_WRITING_POLICY || !SUPPORTED_EDITORIAL_PROTOCOLS.has(issue.editorial_protocol)) {
      throw new Error('Daily issue after 2026-11-30 requires daily-pool-v2 writing policy and supported editorial protocol');
    }
  }
  const fixedEvidence = SUPPORTED_DAILY_WRITING_POLICIES.has(issue.writing_policy);
  const strictUsScope = issue.writing_policy === DAILY_WRITING_POLICY || issue.date > '2026-11-30';
  assertMarketSnapshot(issue, frozenMarket);
  const stories = validateDailyCards(issue, frozenDailyFacts, frozenEventPlan);
  const evidenceProtocol = issue.editorial_protocol !== undefined || issue.items.some(item => item.editorial_protocol !== undefined);
  if (evidenceProtocol) {
    if (!SUPPORTED_EDITORIAL_PROTOCOLS.has(issue.editorial_protocol) || kind !== 'daily' || issue.editorial_schema !== 2 || !fixedEvidence || stories.some(item => item.editorial_protocol !== issue.editorial_protocol)) throw new Error('Inconsistent editorial protocol');
    for (const item of stories) assertEditorialEvidence(item, item, { strictUsScope });
    if (issue.selection_target !== 20 || !Number.isInteger(issue.selection_count) || issue.selection_count !== issue.content_target || issue.selection_shortfall !== 20 - issue.selection_count) throw new Error('Invalid selection target');
  }
  if (issue.writing_policy !== undefined && (!fixedEvidence || kind !== 'daily' || issue.editorial_schema !== 2)) throw new Error('Unsupported issue writing policy');
  if (fixedEvidence) {
    if (stories.some(item => !isDailyUSStory(item, item, { strictUsScope }))) throw new Error('Daily issue contains a story outside its verified US scope');
    const target = issue.content_target, shortfall = target - issue.items.length;
    if (!Number.isInteger(target) || target < issue.items.length || target > 20 || shortfall > 3 || issue.items.length < Math.ceil(target * 0.8) ||
        issue.content_status !== (shortfall ? 'partial' : 'passed') || (shortfall && issue.publication_status !== 'degraded')) throw new Error('Invalid daily content status');
    if (issue.summary_status !== (issue.executive_summary === null ? 'unavailable' : 'available')) throw new Error('Invalid daily summary status');
    assertDailyLeadRate(issue);
    const enforcesOutlookContract = issue.writing_policy === DAILY_WRITING_POLICY || issue.date > '2026-11-18' || (issue.date === '2026-11-18' && (Number(issue.edition?.revision) > 1 || Boolean(issue._diagnostics?.review) || Boolean(issue._diagnostics?.rate_pin) || Boolean(issue.executive_summary?.outlook)));
    if (enforcesOutlookContract && issue.executive_summary !== null && !issue.executive_summary?.outlook?.text) {
      throw new Error('Missing daily 30-day release outlook in executive summary');
    }
  }
  if (issue.daily_fact_policy !== undefined && (issue.daily_fact_policy !== DAILY_FACT_POLICY || kind !== 'daily' || !fixedEvidence || issue.editorial_schema !== 2)) throw new Error('Unsupported daily report fact policy');
  if (frozenDailyFacts && (frozenDailyFacts.daily_fact_policy !== issue.daily_fact_policy ||
      issue.daily_fact_policy && !Array.isArray(frozenDailyFacts.recent_coverage))) throw new Error('Frozen daily report fact policy mismatch');
  if (issue.daily_fact_policy && issue.items.some(item => item.rate_fallback_origin && (
    !['archive', 'normalized'].includes(item.rate_fallback_origin) || item.late_discovery ||
    item.rate_fallback_origin === 'archive' && !isBenchmarkRateStory(item) || !isQualifiedLeadRateStory(item, { upper: issue.window.upper })
  ))) throw new Error('Invalid daily mortgage rate fallback');
  const editorial = { ...issue, items: stories };
  validateWriting(structuredClone(editorial), stories, kind, { fixedOutlook: issue.market_outlook, requireEnglish: issue.editorial_schema === 2, fixedEvidence, allowMissingSummary: fixedEvidence, issueDate: issue.date, dailyEventPolicy: issue.daily_event_policy });
  if (issue.daily_fact_policy) assertDailyFactPolicy(editorial, frozenDailyFacts?.recent_coverage || []);
  return issue;
}

export function dailyEventCompositionDigest(issue) {
  const { items, executive_summary, themes, selection_count, content_target, market_overflow_ids } = issue;
  return digest({ items, executive_summary, themes, selection_count, content_target, market_overflow_ids });
}
export function validateIssueBundle(bundle, expected = {}) {
  const { payload, snapshot, dailyEventPlan } = bundle;
  const { archived = false, ...identity } = expected;
  const issue = validateIssue(payload, { ...identity, frozenMarket: snapshot?.market, frozenDailyFacts: snapshot, frozenEventPlan: dailyEventPlan });
  if (issue.daily_event_policy && !archived && (snapshot?.daily_event_policy !== DAILY_EVENT_POLICY || !Array.isArray(dailyEventPlan?.events) ||
      dailyEventPlan.events.length !== issue.items.filter(item => !item.market_ids).length ||
      dailyEventPlan.approved !== dailyEventCompositionDigest(issue))) throw new Error('Missing or modified approved daily event composition');
  if (!issue.daily_event_policy && dailyEventPlan !== undefined) throw new Error('Missing daily event policy for approved composition');
  return issue;
}

export function reusableIssue(archive, latest, expected) {
  try {
    validateIssue(archive, expected); validateIssue(latest, expected);
    return digest(archive) === digest(latest);
  } catch { return false; }
}
export function validArchive(issue, expected) { try { validateIssue(issue, expected); return true; } catch { return false; } }
