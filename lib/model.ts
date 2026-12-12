// Token Launch Radar — valuation model and board builder (Node 22, standard library only).
//
// Every implied value is derived from the sealed snapshot alone, from three of its figures
// plus a comparable multiple the snapshot itself supplies:
//   implied_value = TVL x category multiple x growth factor x age factor
// The category multiple is the median mcap/TVL of the snapshot's own token protocols in the
// same category, shrunk toward the global median so a thin category cannot swing the board.
// No protocol name is hardcoded anywhere: every number comes from the snapshot.

export interface Protocol {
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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  multiple: number;
  growth_mult: number;
  age_mult: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
}

export interface Radar {
  meta: {
    as_of: string;
    floor_usd: number;
    protocols_total: number;
    pre_token_total: number;
    candidates_total: number;
    watchlist_total: number;
    rows: number;
    global_multiple: number;
    model: string;
  };
  multiples: Record<string, number>;
  rows: BoardRow[];
  live: LiveRow[];
}

const BOARD_SIZE = 200;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function median(nums: number[]): number {
  const a = [...nums].sort((x, y) => x - y);
  const n = a.length;
  if (n === 0) return NaN;
  return n % 2 === 1 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2;
}

/** Parse and lightly validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Snapshot;
  if (!s || typeof s.as_of !== 'string' || !Array.isArray(s.protocols) || !Array.isArray(s.watchlist)) {
    throw new Error('snapshot: not a token-radar snapshot');
  }
  return s;
}

/** Days from a protocol's first tracking day to the snapshot date; null when unreported. */
export function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 86_400_000);
}

/**
 * The comparable multiple per category: median mcap/TVL of the snapshot's token protocols
 * in that category, shrunk toward the global median (weight 12) and clamped to [0.05, 0.6].
 * Each protocol's ratio is winsorized at 2.0 first: a token with a tiny TVL denominator can
 * otherwise read as a 400x multiple from a single observation. Categories with no token
 * protocol at all take the global median.
 */
export function categoryMultiples(snapshot: Snapshot): { global: number; byCategory: Map<string, number> } {
  const token = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0);
  const global = median(token.map((p) => Math.min(p.mcap_usd! / p.tvl_usd, 2)));
  const byCat = new Map<string, number[]>();
  for (const p of token) {
    const c = p.category ?? '(none)';
    const arr = byCat.get(c) ?? [];
    arr.push(Math.min(p.mcap_usd! / p.tvl_usd, 2));
    byCat.set(c, arr);
  }
  const out = new Map<string, number>();
  for (const [c, arr] of byCat) {
    const catMed = median(arr);
    out.set(c, clamp((arr.length * catMed + 12 * global) / (arr.length + 12), 0.05, 0.6));
  }
  return { global, byCategory: out };
}

/** Growth factor from the 7-day TVL change: 0.5% per point, clamped to [0.80, 1.20]. */
export function growthFactor(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 1;
  return clamp(1 + clamp(change7d, -40, 40) * 0.005, 0.8, 1.2);
}

/** Age factor from no-token runtime: 0.92 for a brand-new listing, rising to 1.00 at 3 years. */
export function ageFactor(days: number | null): number {
  if (days === null) return 1;
  return 0.92 + 0.08 * clamp(days / 1095, 0, 1);
}

/** Implied value in whole dollars, plus the factors that produced it. */
export function valueOf(
  p: Protocol,
  multiple: number,
  asOf: string,
): { value: number; growth: number; age: number; ageDaysOut: number | null } {
  const growth = growthFactor(p.change_7d);
  const ageD = ageDays(p.listed_at, asOf);
  const age = ageFactor(ageD);
  return { value: Math.max(1, Math.round(p.tvl_usd * multiple * growth * age)), growth, age, ageDaysOut: ageD };
}

/** A protocol records no token when DefiLlama carries neither a CoinGecko id nor a symbol. */
export const isPreToken = (p: Protocol): boolean => p.gecko_id === null && p.symbol === null;

const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * A launch candidate: records no token and is not a wrapped, staked or bridged product of
 * a token that already trades, not a versioned deployment and not an exchange's own
 * product — the same exclusions the house used to draw the watchlist, extended below the
 * floor. Without this, the board's top would be exchanges and wrapped products.
 */
export function isLaunchCandidate(p: Protocol): boolean {
  if (EXCLUDED_CATEGORIES.has(p.category ?? '')) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/**
 * Build the radar: all 40 watchlist protocols plus the 160 highest-valued other pre-token
 * protocols, ranked by implied value. Values are forced strictly decreasing down the board.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const { global, byCategory } = categoryMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);
  const asOf = snapshot.as_of;

  const preToken = snapshot.protocols.filter(isPreToken);
  const scored = preToken.filter(isLaunchCandidate).map((p) => {
    const multiple = byCategory.get(p.category ?? '(none)') ?? global;
    const { value, growth, age, ageDaysOut } = valueOf(p, multiple, asOf);
    return { p, value, multiple, growth, age, ageDaysOut };
  });
  scored.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  // Every watchlist protocol, then the highest-valued other candidates, up to 200 rows.
  const picked: typeof scored = [];
  for (const s of scored) if (watch.has(s.p.slug)) picked.push(s);
  for (const s of scored) {
    if (picked.length >= BOARD_SIZE) break;
    if (!watch.has(s.p.slug)) picked.push(s);
  }
  picked.sort((a, b) => b.value - a.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const board: BoardRow[] = picked.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.value,
    farm_steps: planFor(s.p),
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.ageDaysOut,
    multiple: Math.round(s.multiple * 1000) / 1000,
    growth_mult: Math.round(s.growth * 1000) / 1000,
    age_mult: Math.round(s.age * 1000) / 1000,
    watchlist: watch.has(s.p.slug),
  }));
  // Force strictly decreasing values so the ranking is a ranking, not a tie.
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd >= board[i - 1]!.implied_value_usd) {
      board[i]!.implied_value_usd = Math.max(1, board[i - 1]!.implied_value_usd - 1);
    }
  }

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, 10)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd! }));

  const multiples: Record<string, number> = {};
  for (const [c, m] of [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    multiples[c] = Math.round(m * 1000) / 1000;
  }

  const radar: Radar = {
    meta: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      protocols_total: snapshot.protocols.length,
      pre_token_total: preToken.length,
      candidates_total: scored.length,
      watchlist_total: snapshot.watchlist.length,
      rows: board.length,
      global_multiple: Math.round(global * 1000) / 1000,
      model: 'implied = TVL x category median mcap/TVL (shrunk to global median) x growth factor x age factor',
    },
    multiples,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The gate's board rules, checked before anything is written. First problem, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows, need 100 to 4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let prev = Infinity;
  for (const r of board) {
    if (!slugs.has(r.slug)) return `row names ${r.slug}, not in the snapshot`;
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
    if (typeof r.name !== 'string' || r.name.trim() === '') return `row ${r.slug} has no name`;
    if (!Number.isInteger(r.rank) || r.rank < 1) return `row ${r.slug} has rank ${r.rank}`;
    if (ranks.has(r.rank)) return `rank ${r.rank} appears twice`;
    ranks.add(r.rank);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 100_000_000_000_000) {
      return `row ${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.implied_value_usd > prev) return `implied value rises at rank ${r.rank}`;
    prev = r.implied_value_usd;
    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `row ${r.slug} has ${r.farm_steps?.length ?? 0} farm steps, need 3 to 12`;
    }
    for (const s of r.farm_steps) {
      const t = typeof s === 'string' ? s.trim() : '';
      if (t.length < 20 || t.length > 600) return `row ${r.slug} has a farm step of ${t.length} characters, need 20 to 600`;
    }
  }
  for (let i = 1; i <= board.length; i++) if (!ranks.has(i)) return `rank ${i} is missing`;
  if (board.length > 1 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) {
    return 'all implied values are equal: not a ranking';
  }
  for (const s of snapshot.watchlist) if (!seen.has(s)) return `watchlist slug ${s} is missing`;
  return null;
}

/** The dashboard's data file: the same board the program writes to board.json. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

// ---------------------------------------------------------------- farm plans
//
// Every row gets six concrete steps: a wallet setup, four steps from its category's
// playbook, and a tracking/exit step. Amounts scale with the protocol's TVL tier and
// gas is priced per chain, so each plan names what it costs and how long it takes.

type Ctx = { amt: string; gas: string; chain: string };
type StepFn = (p: Protocol, c: Ctx) => string;

function tierAmount(tvl: number): string {
  if (tvl >= 1_000_000_000) return '$5,000';
  if (tvl >= 200_000_000) return '$2,000';
  if (tvl >= 50_000_000) return '$500';
  return '$200';
}

function gasNote(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 'about $8–25 per transaction';
  if (c === 'solana') return 'about $0.01 per transaction';
  if (c === 'bitcoin') return 'about $2–10 per transaction';
  if (
    ['base', 'arbitrum', 'optimism', 'polygon', 'unichain', 'katana', 'hemi', 'monad', 'starknet', 'bnb chain', 'avalanche', 'zksync', 'linea', 'scroll', 'blast', 'mode', 'fraxtal'].includes(c)
  ) {
    return 'about $0.10–0.50 per transaction';
  }
  return 'a few dollars per transaction';
}

const SETUP_STEP: StepFn = (p, c) =>
  `Set up a fresh wallet address just for farming ${p.name}, then fund it with ${c.amt} plus gas money on ${c.chain} (${c.gas} in gas). Keep the seed phrase offline and never share it. About 15 minutes.`;

const TRACK_STEP: StepFn = (p) =>
  `Track the position weekly (10 minutes): check ${p.name}'s points or position page, watch for a token announcement or snapshot date, and know the exit queue — unstaking or withdrawal can take 7–14 days, so never leave it to the last day.`;

const CATEGORY_STEPS: Record<string, StepFn[]> = {
  'Risk Curators': [
    (p, c) => `Open ${p.name} on ${c.chain} and compare its curated vaults: 30-day APY, curator track record and fees. Pick one vault whose strategy you understand and deposit half your ${c.amt} first (${c.gas} in gas, 5 minutes).`,
    (p, c) => `Deposit the other half of your ${c.amt} after a week if the vault's APY and curator updates look steady. A vault that changes strategy without notice is a reason to leave, not to add.`,
    (p) => `Check the vault's withdrawal queue and lock-up before you deposit: some curated vaults take 7–14 days to exit, so keep an exit buffer outside the vault.`,
    (p) => `Follow the curator's reports and any points or loyalty program ${p.name} runs. Curators often reward early depositors first, so a small early position beats a late large one.`,
  ],
  Dexs: [
    (p, c) => `Open ${p.name} on ${c.chain} and pick a pool with real volume — daily volume above $1M and fees that beat the pool's 7-day impermanent loss. Start with a ${c.amt} position split across the pool's two tokens.`,
    (p) => `Add liquidity in the pool's active price range, not the full range: a tighter range earns more fees but needs rebalancing when the price moves out of it. Check the range weekly (10 minutes).`,
    (p, c) => `Collect trading fees weekly and decide whether to compound them back into the pool or hold them as ${c.chain} gas money. Do not let unclaimed fees sit for a month.`,
    (p) => `If ${p.name} runs a points program or gauge vote, vote with your LP position for the pool you are in — gauges often direct extra rewards to the pools that vote for themselves.`,
  ],
  'Onchain Capital Allocator': [
    (p, c) => `Read ${p.name}'s allocator mandates on ${c.chain}: which strategies it funds, its fees and its past returns. Allocate ${c.amt} to the mandate whose risk you understand, not the one with the highest headline APY.`,
    (p, c) => `Split the allocation across two mandates if ${p.name} offers more than one — a 60/40 split limits the damage if one strategy underperforms. Rebalance monthly (15 minutes).`,
    (p) => `Track the allocator's net asset value weekly. A mandate that trails its benchmark for two straight months is a signal to rotate into a steadier one.`,
    (p) => `Watch for ${p.name}'s governance or allocator token plans: allocators often reward the addresses that supplied capital before any announcement, so keep your position open and documented.`,
  ],
  RWA: [
    (p, c) => `Check whether ${p.name} needs KYC or an allowlist before you can buy: most tokenized real-world assets on ${c.chain} do. Complete it first — it takes 1–3 days and usually a government ID.`,
    (p, c) => `Buy ${c.amt} of ${p.name}'s tokenized asset (T-bills, credit or real estate, whichever it offers) and confirm the yield rate and payout schedule in the app before you confirm the transaction (${c.gas} in gas).`,
    (p) => `Note the redemption terms: some RWA products redeem only on set dates or with a 30-day notice. Keep enough liquid funds outside the position to cover that wait.`,
    (p) => `Check the secondary market for ${p.name}'s tokens monthly. A token trading below its net asset value can be a cheaper entry; one trading above it is a reason to take profits, not to chase.`,
  ],
  Lending: [
    (p, c) => `Supply ${c.amt} of collateral to ${p.name} on ${c.chain} (${c.gas} in gas, 5 minutes). Start with a blue-chip asset, not a volatile one, and keep your borrow below 50% of your collateral.`,
    (p) => `Borrow a stablecoin against the collateral only if you have a use for it — idle borrowed funds still pay interest. Write down your liquidation price the moment you borrow.`,
    (p, c) => `Set a price alert 15% above your liquidation price. If it triggers, repay part of the loan or add collateral the same day; liquidations on ${c.chain} cost a 5–10% penalty.`,
    (p) => `If ${p.name} runs a points program, your supply and borrow both usually count. Keep the position open through any snapshot dates it announces, and never close it the day before one.`,
  ],
  Yield: [
    (p, c) => `Deposit ${c.amt} into ${p.name}'s highest-TVL yield vault on ${c.chain} (${c.gas} in gas). Read the strategy first: know what it farms and what token it pays out in.`,
    (p) => `Turn on auto-compounding if ${p.name} offers it — a vault that compounds weekly beats one that pays out and sits idle by roughly the fee it would otherwise lose.`,
    (p, c) => `Harvest or claim rewards every 1–2 weeks, not daily: on ${c.chain} each claim costs gas, and daily claims can eat the yield on a ${c.amt} position.`,
    (p) => `Compare the vault's 30-day APY with its 7-day APY monthly. A vault whose APY halves in a month is usually a strategy that stopped working, not a buying opportunity.`,
  ],
};

Object.assign(CATEGORY_STEPS, {
  Derivatives: [
    (p, c) => `Open a ${c.amt} test position on ${p.name}'s perps or derivatives market on ${c.chain}. Use isolated margin, not cross margin, and risk no more than 2% of the position per trade.`,
    (p) => `Set a stop-loss and a take-profit when you open the position — ${p.name}'s markets move fast, and an unguarded position can liquidate while you sleep.`,
    (p) => `Track the funding rate before each trade: a funding rate above 0.1% per 8 hours means longs are paying shorts heavily, so the crowded side is usually the wrong one.`,
    (p) => `Keep a trading journal for two weeks (5 minutes a day): entry, exit, funding paid and reason. If the journal shows losses, shrink the position before adding size.`,
  ],
  CDP: [
    (p, c) => `Open a vault on ${p.name} on ${c.chain} and deposit ${c.amt} of collateral (${c.gas} in gas). Keep the collateral ratio above 200% — below 150% most CDPs start liquidating.`,
    (p) => `Mint a stablecoin against the vault only up to half of what the ratio allows, and write down the exact price at which liquidation starts.`,
    (p) => `Set a price alert 20% above your liquidation price. If it fires, repay debt or add collateral the same day; CDP liquidations take a 10%+ penalty.`,
    (p) => `Watch ${p.name}'s stability fee monthly: a fee that doubles makes the minted stablecoin expensive to hold, and repaying early beats paying it for a year.`,
  ],
  'Yield Aggregator': [
    (p, c) => `Deposit ${c.amt} into ${p.name}'s top auto-compounding vault on ${c.chain}. Check what the vault farms and what its 30-day APY is before you deposit (${c.gas} in gas).`,
    (p) => `Let the vault compound for at least 30 days: aggregators earn their edge over weeks, and withdrawing in the first week usually loses money to entry and exit fees.`,
    (p) => `Compare ${p.name}'s vault APY with the underlying farm's APY monthly. If the aggregator keeps less than 80% of the underlying yield after fees, switch vaults.`,
    (p) => `If ${p.name} issues points or a loyalty score, keep the deposit open through announced snapshot dates — aggregators often reward the wallets that stayed in longest.`,
  ],
  'Basis Trading': [
    (p, c) => `Deposit ${c.amt} into ${p.name}'s basis vault on ${c.chain} (${c.gas} in gas). A basis trade earns the funding rate, so read the current funding rate first — below 0.05% per 8 hours it barely pays.`,
    (p) => `Check the vault's delta neutrality weekly: a basis vault that drifts long or short stops being a basis trade and becomes a directional bet. Exit if it drifts for two weeks.`,
    (p) => `Track funding rates on the underlying exchange daily for a week (5 minutes a day). Negative funding for three straight days is a sign the trade has flipped against you.`,
    (p) => `Plan your exit before you enter: basis vaults can queue withdrawals for 7 days, so never put in money you need next week.`,
  ],
  Chain: [
    (p, c) => `Bridge ${c.amt} onto ${p.name} using its official bridge (${c.gas} in gas). Use the official route, not a third-party one, for your first transfer — it costs a little more but avoids bridge risk.`,
    (p) => `Use a native app on ${p.name} — a DEX swap or a lending deposit — within your first week. Early users of a new chain's apps are usually the ones its points programs remember.`,
    (p, c) => `Stake or delegate part of your ${c.amt} with a validator that has less than 5% of total stake, if ${p.name} supports it. Smaller validators pay the same yield and keep the chain decentralized.`,
    (p) => `Keep a ${p.name} gas reserve of about $20 in the chain's native token at all times. Running out of gas mid-transaction on a new chain is the most common way beginners lose funds.`,
  ],
  'Staking Pool': [
    (p, c) => `Stake ${c.amt} in ${p.name}'s pool on ${c.chain} (${c.gas} in gas). Pick a pool with a public validator set and a stated commission below 10%.`,
    (p) => `Check the pool's uptime and slashing history before you stake: a pool that has been slashed once is more likely to be slashed again.`,
    (p) => `Note the unstaking queue — most staking pools take 7–21 days to return funds. Never stake money you need within a month.`,
    (p, c) => `Compound staking rewards monthly, not daily: each claim costs gas, and on a ${c.amt} stake daily claims cost more than they earn.`,
  ],
});

// Smaller categories share a family playbook keyed to what the protocol does.
const VAULT_STEPS: StepFn[] = [
  (p, c) => `Deposit ${c.amt} into ${p.name}'s main vault or strategy on ${c.chain} (${c.gas} in gas). Read the strategy description first and only deposit into one you can explain in a sentence.`,
  (p, c) => `Start with half the amount and add the rest after one week if the vault's returns and reports look steady. A strategy that changes without notice is a reason to leave.`,
  (p) => `Check the vault's fees and exit terms before you deposit: performance fees above 20% and exit queues longer than 14 days both eat small positions.`,
  (p) => `Track the vault weekly (10 minutes) and keep a note of its points or loyalty program — vaults often reward the earliest depositors first.`,
];

const MINT_STEPS: StepFn[] = [
  (p, c) => `Open ${p.name} on ${c.chain} and mint or wrap ${c.amt} of the asset it issues (${c.gas} in gas). Confirm the peg, the backing and the redemption route before you confirm.`,
  (p) => `Check the collateral or reserve ratio the same day you mint: a ratio below the protocol's stated minimum is a warning sign, not a buying opportunity.`,
  (p) => `Test redemption with a small amount first — redeem 10% and confirm it arrives before you mint the rest. A mint that cannot redeem is a trap.`,
  (p) => `Watch the peg weekly. A token trading more than 2% off its peg for a week means the mechanism is stressed; reduce exposure until it recovers.`,
];

const USE_STEPS: StepFn[] = [
  (p, c) => `Connect your wallet to ${p.name} on ${c.chain} and make a first ${c.amt} transaction through its main flow (${c.gas} in gas). Keep the receipt and the transaction hash — they are your proof of early use.`,
  (p) => `Repeat the flow at least three times over two weeks, on different days. One-off users rarely count for points or airdrops; regular users do.`,
  (p, c) => `Check whether ${p.name} runs a points, volume or loyalty program and what counts toward it. If volume counts, split your ${c.amt} into several transactions instead of one.`,
  (p) => `Follow ${p.name}'s announcements for snapshot dates and keep using the product through them — activity that stops before a snapshot usually scores nothing.`,
];

function familyFor(category: string | null): StepFn[] {
  switch (category) {
    case 'Liquidity Manager':
    case 'Leveraged Farming':
    case 'Restaking':
    case 'Indexes':
    case 'CDP Manager':
    case 'Farm':
      return VAULT_STEPS;
    case 'Anchor BTC':
    case 'Decentralized BTC':
    case 'Dual-Token Stablecoin':
    case 'Stablecoin Wrapper':
    case 'Collateral Markets':
    case 'Uncollateralized Lending':
    case 'Interest Rate Derivatives':
      return MINT_STEPS;
    default:
      return USE_STEPS;
  }
}

/** Six concrete steps for one protocol: setup, four from its category, tracking and exit. */
export function planFor(p: Protocol): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'Ethereum';
  const ctx: Ctx = { amt: tierAmount(p.tvl_usd), gas: gasNote(chain), chain };
  const middle = CATEGORY_STEPS[p.category ?? ''] ?? familyFor(p.category);
  return [SETUP_STEP(p, ctx), ...middle.map((fn) => fn(p, ctx)), TRACK_STEP(p, ctx)];
}
