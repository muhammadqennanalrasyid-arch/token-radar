// Token Radar scoring model, radar-2.
//
// The model turns one sealed DefiLlama snapshot into a ranked board of
// pre-token protocols. Two ideas carry it:
//
//  1. Comparables. A protocol with no token is worth what the market pays
//     per dollar of TVL for a token that already trades in the same
//     category: the median market-cap/TVL ratio of that category's
//     live-token protocols, or the global median when the category has
//     fewer than three such peers. The ratio is clamped to [0.05, 0.60].
//  2. The board is the floor, not the ceiling. Every watchlist slug is
//     ranked, and the early radar adds pre-token protocols below the
//     watchlist floor, strongest TVL first, so the board finds rows the
//     watchlist alone would miss. Live-token protocols are never ranked;
//     they are set aside with their market caps shown.
//
// Implied value is a function of the snapshot's own figures only — TVL,
// seven-day growth, age since first listing, chain count — and the
// category multiple. No name is ever special-cased, and the same code
// scores every row. The dashboard re-runs this arithmetic in the page,
// so the numbers it shows and the numbers board.json carries agree.

/** One protocol record from the sealed snapshot: exactly its ten fields. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Every tunable number of the model, in one place, so the dashboard can state them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  min_peers: number;
  chain_step: number;
  chain_max: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  multiple_floor: 0.05,
  multiple_cap: 0.6,
  min_peers: 3,
  chain_step: 0.03,
  chain_max: 5,
};

/** The version label the dashboard prints beside the model. */
export const MODEL_VERSION = 'radar-2';

/** How many early pre-token rows the board carries below the watchlist floor. */
export const EARLY_ROWS = 200;

/** How many live-token protocols the dashboard's live view lists. */
export const LIVE_ROWS = 24;

/** One farm step: what to do, what it costs, how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    multiple: number;
    peers: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The compact row the dashboard renders, its farm plan derived in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  multiple: number;
  peers: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A protocol whose token already trades: shown at its market cap, never ranked. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs to render, in one object. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_multiple: number;
  watchlist_slugs: string[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** The snapshot is not shaped the way this model scores it. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/** Round to four decimals. The multiple is rounded before the implied value is computed. */
const round4dp = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Clamp `n` into [`lo`, `hi`]. */
const clampNum = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** `value` when it is a finite number, else `fallback`. */
function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `from` to `to`, never below zero; null when a date is missing or unparsable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${asOf}T00:00:00Z`);
  const listed = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(listed)) return null;
  return Math.max(0, Math.floor((start - listed) / MS_PER_DAY));
}

/** The median of `values`, or null for an empty list. */
function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[mid] as number;
  return ((ordered[mid - 1] as number) + (ordered[mid] as number)) / 2;
}

/** The comparables table: a multiple per category plus the global fallback. */
export interface ComparablesTable {
  byCategory: Map<string, { multiple: number; peers: number }>;
  global: number;
}

/**
 * Build the comparables table from the snapshot's live-token protocols.
 * Each category with at least `min_peers` live-token protocols gets the
 * median of their market-cap/TVL ratios; the rest use the global median.
 * Every multiple is clamped into the model's range.
 */
export function comparables(snapshot: Snapshot, model: ModelConstants): ComparablesTable {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0);
  const ratiosOf = (ps: SnapshotProtocol[]): number[] => ps.map((p) => (p.mcap_usd as number) / p.tvl_usd);
  const globalRaw = medianOf(ratiosOf(live)) ?? 0.2;
  const clampMultiple = (v: number): number => clampNum(v, model.multiple_floor, model.multiple_cap);
  const global = clampMultiple(globalRaw);
  const perCategory = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? 'Other';
    const bucket = perCategory.get(key);
    if (bucket === undefined) perCategory.set(key, [(p.mcap_usd as number) / p.tvl_usd]);
    else bucket.push((p.mcap_usd as number) / p.tvl_usd);
  }
  const byCategory = new Map<string, { multiple: number; peers: number }>();
  for (const [key, ratios] of perCategory) {
    if (ratios.length < model.min_peers) continue;
    byCategory.set(key, { multiple: clampMultiple(medianOf(ratios) ?? globalRaw), peers: ratios.length });
  }
  return { byCategory, global };
}

/** The multiple a protocol gets: its category's comparables, else the global median. */
export function multipleFor(p: SnapshotProtocol, table: ComparablesTable): { multiple: number; peers: number } {
  const hit = table.byCategory.get(p.category ?? 'Other');
  return hit !== undefined ? hit : { multiple: table.global, peers: 0 };
}

/** The growth factor: the seven-day change, clamped, weighted at half strength. */
function growthFactor(change7d: number | null, model: ModelConstants): { pct: number; mult: number } {
  const pct = clampNum(finiteOr(change7d, 0), model.growth_floor, model.growth_cap);
  return { pct, mult: 1 + (pct / 100) * model.growth_weight };
}

/** The maturity factor: older protocols with no token score closer to the full weight. */
function maturityFactor(age: number | null, model: ModelConstants): number {
  const days = age ?? model.unknown_age_days;
  const capped = clampNum(Math.max(days, 0), 0, model.maturity_days);
  return model.maturity_floor + (capped / model.maturity_days) * model.maturity_range;
}

/** The chain factor: a small premium per extra chain, up to the cap. */
function chainFactor(chainCount: number, model: ModelConstants): number {
  const n = clampNum(Math.max(chainCount, 1), 1, model.chain_max);
  return 1 + model.chain_step * (n - 1);
}

/** Everything the implied value of one protocol is made of. */
export interface ImpliedBreakdown {
  implied: number;
  multiple: number;
  peers: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  age: number | null;
}

/**
 * Score one protocol. The multiple is rounded to four decimals before the
 * implied value is computed, so the dashboard — which reads the rounded
 * multiple from the board — recomputes exactly the number board.json carries.
 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  table: ComparablesTable,
): ImpliedBreakdown {
  const age = ageDays(asOf, protocol.listed_at);
  const picked = multipleFor(protocol, table);
  const multiple = round4dp(picked.multiple);
  const growth = growthFactor(protocol.change_7d, model);
  const maturityMult = maturityFactor(age, model);
  const chainMult = chainFactor(protocol.chains.length, model);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growth.mult * maturityMult * chainMult));
  return {
    implied,
    multiple,
    peers: picked.peers,
    growthPct: growth.pct,
    growthMult: growth.mult,
    maturityMult,
    chainMult,
    age,
  };
}

/** A name ending in a version marker is a pool of another protocol, not a protocol itself. */
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A protocol records no token at all: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A protocol the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSION_MARKER.test(p.name);
}

/** Index the snapshot's protocols by slug. */
function indexBySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const index = new Map<string, SnapshotProtocol>();
  for (const p of protocols) index.set(p.slug, p);
  return index;
}

/** Compare two protocols by implied value, strongest first, slug as the tiebreak. */
function byImpliedDesc(a: { implied: number; slug: string }, b: { implied: number; slug: string }): number {
  if (b.implied !== a.implied) return b.implied - a.implied;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** Compare two protocols by TVL, strongest first, slug as the tiebreak. */
function byTvlDesc(a: SnapshotProtocol, b: SnapshotProtocol): number {
  if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** Rank the board: every watchlist slug, plus the early pre-token rows below the floor. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = comparables(snapshot, model);
  const index = indexBySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug it names is ranked.
  for (const slug of snapshot.watchlist) {
    const found = index.get(slug);
    if (found !== undefined) chosen.set(slug, found);
  }
  // The early radar: pre-token protocols below the watchlist floor, by TVL.
  // A chosen protocol stays chosen; the early rows only add to the board.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort(byTvlDesc)
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model, table);
    return { slug: p.slug, protocol: p, value: v };
  });
  scored.sort((a, b) => byImpliedDesc({ implied: a.value.implied, slug: a.slug }, { implied: b.value.implied, slug: b.slug }));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.protocol.slug,
    name: s.protocol.name,
    category: s.protocol.category,
    chains: s.protocol.chains,
    tvl_usd: s.protocol.tvl_usd,
    change_7d: s.protocol.change_7d,
    mcap_usd: s.protocol.mcap_usd,
    listed_at: s.protocol.listed_at,
    gecko_id: s.protocol.gecko_id,
    symbol: s.protocol.symbol,
    token_status: 'pre-token',
    age_days: s.value.age,
    implied_value_usd: s.value.implied,
    model: {
      multiple: round4dp(s.value.multiple),
      peers: s.value.peers,
      growth_pct: s.value.growthPct,
      growth_multiplier: round4dp(s.value.growthMult),
      maturity_multiplier: round4dp(s.value.maturityMult),
      chain_multiplier: round4dp(s.value.chainMult),
      age_days: s.value.age,
    },
    farm_steps: farmSteps(s.protocol, s.value.age).map(stepText),
  }));
}

/** One farm step as a single string, inside the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function firstChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? (p.chains[0] as string) : 'its main chain';
}

/** The capital one farm position needs, from the protocol's own TVL. */
function capitalNeeded(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer window. */
function holdDays(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** One farm action rule: the category words it matches, and the step it writes. */
interface ActionRule {
  keys: string[];
  write: (name: string, capital: number, chain: string) => string;
}

/**
 * The farm action table, in match order. The first rule whose words appear
 * in the protocol's category wins; the last rule is the default for anything
 * uncategorised. The strings are the plan itself: concrete, with a capital
 * amount and a chain, never a slogan.
 */
const ACTION_RULES: ActionRule[] = [
  { keys: ['lend', 'cdp', 'collateral'], write: (n, c, ch) => `Supply $${c} of USDC to ${n} on ${ch} and keep the position open.` },
  { keys: ['dex', 'yield', 'leveraged farm'], write: (n, c, ch) => `Provide $${c} of liquidity to ${n}'s main pool on ${ch} and keep the position open.` },
  { keys: ['bridge'], write: (n, c, ch) => `Bridge $${c} of USDC to ${ch} through ${n} and use the bridged funds in its app.` },
  { keys: ['staking', 'restak'], write: (n, c, ch) => `Stake $${c} of the chain's staking asset through ${n} and keep the receipt.` },
  { keys: ['perpetual', 'derivative'], write: (n, c, ch) => `Deposit $${c} of USDC as margin on ${n} and open one small hedge.` },
  { keys: ['prediction'], write: (n, c, ch) => `Fund $${c} and place one market position on ${n}.` },
  { keys: ['curator', 'allocator'], write: (n, c, ch) => `Deposit $${c} into a ${n} vault on ${ch} and keep the shares.` },
  { keys: ['stable'], write: (n, c, ch) => `Mint or deposit $${c} of the stable asset through ${n} on ${ch}.` },
  { keys: ['rwa'], write: (n, c, ch) => `Mint $${c} of the protocol's yield asset on ${ch} and hold it.` },
  { keys: ['insurance'], write: (n, c, ch) => `Buy $${c} of cover from ${n} on ${ch} and keep the policy.` },
  { keys: ['launchpad'], write: (n, c, ch) => `Join ${n}'s next launch allocation on ${ch} with $${c} and complete its tasks.` },
  { keys: ['farm'], write: (n, c, ch) => `Stake $${c} into ${n}'s farm on ${ch} and claim only from its own page.` },
  { keys: [], write: (n, c, ch) => `Deposit $${c} of USDC into ${n} on ${ch} and keep the position open.` },
];

/** The farm action for one protocol: the first table rule its category matches. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const category = (p.category ?? '').toLowerCase();
  for (const rule of ACTION_RULES) {
    if (rule.keys.length === 0) return rule.write(p.name, capital, chain);
    if (rule.keys.some((k) => category.includes(k))) return rule.write(p.name, capital, chain);
  }
  return `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time.
 * The plan is derived from the protocol's own record (category, chains,
 * TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = firstChain(p);
  const capital = capitalNeeded(p);
  const hold = holdDays(age);
  const gas = capital >= 150 ? 8 : 4;
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, its farm plan derived in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    multiple: row.model.multiple,
    peers: row.model.peers,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const table = comparables(snapshot, model);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_multiple: round4dp(table.global),
    watchlist_slugs: [...snapshot.watchlist],
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** Read one required string field, or refuse with the field's name. */
function snapshotString(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new SnapshotError(`snapshot.json has no ${key}`);
  return v;
}

/** Read one optional string field, or null when it is absent or not a string. */
function snapshotMaybeString(o: Record<string, unknown>, key: string): string | null {
  const v = o[key];
  return typeof v === 'string' ? v : null;
}

/** Read one optional finite number field, or null when it is absent or not finite. */
function snapshotMaybeNumber(o: Record<string, unknown>, key: string): number | null {
  const v = o[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  const asOf = snapshotString(o, 'as_of');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new SnapshotError('snapshot.json has no as_of date');
  const source = snapshotString(o, 'source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug as string,
      name: p.name as string,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd as number,
      change_7d: snapshotMaybeNumber(p, 'change_7d'),
      mcap_usd: snapshotMaybeNumber(p, 'mcap_usd'),
      listed_at: snapshotMaybeString(p, 'listed_at'),
      gecko_id: snapshotMaybeString(p, 'gecko_id'),
      symbol: snapshotMaybeString(p, 'symbol'),
    };
  });
  return {
    as_of: asOf,
    source,
    floor_usd: o.floor_usd as number,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if ((ranks[i] as number) !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if ((board[i] as BoardRow).implied_value_usd > (board[i - 1] as BoardRow).implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && (board[0] as BoardRow).implied_value_usd === (board[board.length - 1] as BoardRow).implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${(board[0] as BoardRow).implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
