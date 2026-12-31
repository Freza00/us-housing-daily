import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MARKET_CALENDAR_CODES } from '../lib/market-calendar.mjs';
import { DAILY_EVENT_STORY_RELEASES, dailyEventId } from '../lib/daily-events.mjs';
import { dailyEventReleaseAgencies, dailyEventReleaseFamily, releaseIdentity } from '../../public/daily-cards.mjs';

// Every calendar family has an explicit treatment. Do not infer that two
// reports are identical just because both are about the same indicator.
// Unimplemented attachment is intentional and requires a real failing example
// plus a negative control before it is changed to an automatic merge.
const dedicated = {
  pmms: 'benchmark lead / independent fallback',
  mba: 'late exact prior observation only',
  fed: 'policy-story grouping; hard-data attachment unsupported',
  gdp: 'quarterly revisions and separate measures',
  claims: 'initial and continuing claims have different reference weeks',
  jolts: 'calendar-only until same-release identity is proven',
  retail: 'calendar-only until same-release identity is proven',
  sentiment: 'preliminary and final estimates must remain distinct',
  zillow: 'national vs local and home value series must remain distinct',
  apartmentlist: 'national vs local and rent series must remain distinct'
};

test('every market-calendar family has a deliberate story/card ownership strategy', () => {
  const families = [...new Set(MARKET_CALENDAR_CODES.map(dailyEventReleaseFamily))].sort();
  const recognized = Object.keys(DAILY_EVENT_STORY_RELEASES);
  assert.deepEqual(recognized.filter(key => Object.hasOwn(dedicated, key)), [], 'family must have only one primary strategy');
  assert.deepEqual(families, [...recognized, ...Object.keys(dedicated)].sort(), 'new calendar family needs explicit strategy and test evidence');
  for (const [series, issuer] of Object.entries(DAILY_EVENT_STORY_RELEASES)) {
    assert.equal(dailyEventReleaseAgencies[series], issuer, `news and hard-data issuer disagree for ${series}`);
  }
  for (const family of Object.keys(dailyEventReleaseAgencies)) {
    assert(families.includes(family), `orphaned hard-data family: ${family}`);
  }
});


test('release family identity is stable across source changes but never across an issuer, period, series or revision', () => {
  const report = {issuer:'bea', series:'pce', period:'2026-11', version:'current', released_on:'2026-12-23', claims:[{code:'pce',measure:'yoy',value:3.8}]};
  const sourceA = {id:'original-official'};
  const sourceB = {id:'additional-media'};
  assert.notEqual(dailyEventId([sourceA]), dailyEventId([sourceA, sourceB]));
  assert.equal(releaseIdentity(report), releaseIdentity({...report, official_link:'https://bea.gov/news/1', claims:[]}));
  for (const changed of [{issuer:'bls'},{series:'gdp'},{period:'2026-Q3'},{version:'revised'}]) {
    assert.notEqual(releaseIdentity(report), releaseIdentity({...report,...changed}));
  }
  assert.equal(releaseIdentity({...report,period:null}), null);
  // Report-family identity is not evidence of sameness: actual date and conflict
  // handling remain in the association rules, tested in daily-events.test.mjs.
  assert.equal(releaseIdentity(report), releaseIdentity({...report,released_on:'2026-12-24'}));
});
