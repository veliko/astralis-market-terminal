import type {
  ActiveAspect,
  AspectType,
  BodyId,
  BodyTelemetry,
  EphemerisSnapshot,
} from './ephemeris';

export type TooltipDirectionTone = 'BULLISH' | 'BEARISH' | 'VOLATILE' | 'ROTATIONAL';

export interface AspectTooltipIntel {
  headline: string;
  directionTone: TooltipDirectionTone;
  directionBadge: string;
  directionRationale: string;
  geometryMechanism: string;
  sectors: string[];
  actors: string[];
  implication: string;
}

export interface BodyTooltipIntel {
  archetypeRole: string;
  cyclePeriod: string;
  directionTone: TooltipDirectionTone;
  directionBadge: string;
  signRegimeRead: string;
  sectors: string[];
  actors: string[];
  topAspects: ActiveAspect[];
}

interface BodyDomainProfile {
  archetypeRole: string;
  cyclePeriod: string;
  sectors: string[];
  actors: string[];
}

const BODY_PROFILES: Record<BodyId, BodyDomainProfile> = {
  Sun: {
    archetypeRole: 'Benchmark Index Spotlight, Sovereign Core & Seasonal Liquidity',
    cyclePeriod: '365.25d Annual Cycle',
    sectors: ['Mega-Cap Index Core', 'Gold & Reserve Assets', 'Sovereign Benchmarks'],
    actors: ['Sovereign Wealth Funds', 'Passive Index Flows', 'Institutional Benchmarkers'],
  },
  Moon: {
    archetypeRole: 'Intraday Order-Flow, 0DTE Gamma & Short-Horizon Liquidity Rhythm',
    cyclePeriod: '27.3d Sidereal / 29.5d Synodic',
    sectors: ['Index Futures (ES/NQ)', 'Overnight Repo & FX', 'High-Beta Retail Basket'],
    actors: ['0DTE Options Dealers', 'HFT Market Makers', 'Intraday Retail Flows'],
  },
  Mercury: {
    archetypeRole: 'Price Discovery, High-Frequency Tape, Semis & Comms Infrastructure',
    cyclePeriod: '88d Orbital / ~116d Synodic Rx',
    sectors: ['Semiconductors', 'Software & Exchanges', 'Transport & Logistics'],
    actors: ['Quant / Stat-Arb Desks', 'Short-Term Systematic CTAs', 'Execution Algos'],
  },
  Venus: {
    archetypeRole: 'Valuation Multiples, Credit Spreads, Carry Trades & Consumer Wealth',
    cyclePeriod: '225d Orbital / 584d Synodic Rx',
    sectors: ['IG/HY Credit Spreads', 'Financials & Luxury', 'FX Carry & Copper'],
    actors: ['Credit Desk Underwriters', 'FX Carry & Risk-Parity', 'L/S Valuation Funds'],
  },
  Mars: {
    archetypeRole: 'Directional Momentum, Vol Expansion, Energy/Defense & CapEx Impulse',
    cyclePeriod: '687d (~1.88y) Orbital / 780d Rx',
    sectors: ['Defense & Aerospace', 'Energy & Industrials', 'Momentum Factor & VIX'],
    actors: ['Trend-Following CTAs', 'Macro Directional Pods', 'Volatility Hedgers'],
  },
  Jupiter: {
    archetypeRole: 'Global Liquidity Expansion, Risk Appetite & Equity Multiple Re-Rating',
    cyclePeriod: '11.86y Jovian Liquidity Cycle',
    sectors: ['Growth & Cloud Equities', 'IPO / Venture Issuance', 'Broad Risk Beta'],
    actors: ['Global Long-Only Allocators', 'Crossover Growth Funds', 'Pro-Cyclical Macro'],
  },
  Saturn: {
    archetypeRole: 'Cost of Capital, Term Premium, Underwriting Discipline & Structural Floor',
    cyclePeriod: '29.46y Credit & CapEx Cycle',
    sectors: ['Long-End Treasuries', 'Money-Center Banks & CRE', 'Utilities & Quality Value'],
    actors: ['Fixed-Income Real Money', 'Bond Vigilantes', 'Risk & Margin Committees'],
  },
  NorthNode: {
    archetypeRole: 'Secular Capital Inflow Vector & Structural Allocation Magnet',
    cyclePeriod: '18.61y Lunar Nodal Precession',
    sectors: ['Frontier CapEx Themes', 'Secular Market Leaders', 'New Cycle Infrastructure'],
    actors: ['Multi-Year Mandate Allocators', 'Pensions & Endowments', 'Thematic Inflows'],
  },
  SouthNode: {
    archetypeRole: 'Valuation Audit, Leverage Drain & Crowded-Consensus De-Grossing',
    cyclePeriod: '18.61y Lunar Nodal Precession',
    sectors: ['Crowded Consensus Longs', 'Stretched Multiple Cohorts', 'Legacy Incumbents'],
    actors: ['Hedge Fund De-Grossing', 'Valuation Short-Sellers', 'Collateral / Margin Desks'],
  },
  Uranus: {
    archetypeRole: 'Technological Disruption, Compute/Grid Shock & Tail-Risk Convexity',
    cyclePeriod: '84.0y Secular Innovation Cycle',
    sectors: ['AI / Compute & Semis', 'Power Grid & Nuclear', 'Digital Assets & Tail Vol'],
    actors: ['Convexity & Tail-Risk Desks', 'Deep-Tech / Venture Capital', 'Gamma Buyers'],
  },
  Neptune: {
    archetypeRole: 'Monetary Narrative, Liquidity Illusion, Commodities & Debasement Flows',
    cyclePeriod: '164.8y Secular Monetary Cycle',
    sectors: ['Precious Metals & Oil/LNG', 'Biotech & Narrative Themes', 'FX Debasement Hedges'],
    actors: ['Real-Asset Allocators', 'Thematic Momentum Flows', 'Global FX Macro'],
  },
  Pluto: {
    archetypeRole: 'Sovereign Debt Architecture, Fiscal Dominance & Balance-Sheet Power',
    cyclePeriod: '248.0y Sovereign Regime Cycle',
    sectors: ['Sovereign Debt & Central Banks', 'Critical Minerals & Defense', 'Private Credit'],
    actors: ['Treasury & Central Bank Desks', 'Sovereign Creditors', 'Distressed / Special-Sits'],
  },
};

const SIGN_SECTOR_CONTEXT: Record<
  string,
  { sectorTag: string; theme: string }
> = {
  Aries: {
    sectorTag: 'Defense & Early-Cycle Beta',
    theme: 'front-loaded capex, defense/industrial impulse, and aggressive rate-positioning',
  },
  Taurus: {
    sectorTag: 'Hard Collateral & Banking',
    theme: 'tangible collateral, real assets, net-interest margin, and balance-sheet durability',
  },
  Gemini: {
    sectorTag: 'AI Comms & Cloud Semis',
    theme: 'high-velocity information tech, semiconductors, and two-way narrative dispersion',
  },
  Cancer: {
    sectorTag: 'Housing & Domestic Liquidity',
    theme: 'housing/mortgage sensitivity, domestic staples, and precautionary cash buffers',
  },
  Leo: {
    sectorTag: 'Mega-Cap Flagships & Gold',
    theme: 'flagship index concentration, sovereign/gold prestige, and crowded leadership multiples',
  },
  Virgo: {
    sectorTag: 'Margin Quality & Industrial Tech',
    theme: 'strict free-cash-flow auditing, margin efficiency, and operational supply-chain discipline',
  },
  Libra: {
    sectorTag: 'Cross-Rates, Credit & M&A',
    theme: 'yield-curve arbitrage, FX cross-rate balance, and capital-markets deal issuance',
  },
  Scorpio: {
    sectorTag: 'Private Credit & Refi Plumbing',
    theme: 'debt refinancing walls, repo/collateral plumbing, and leveraged balance-sheet repricing',
  },
  Sagittarius: {
    sectorTag: 'Global Trade, EM & Fiscal Beta',
    theme: 'cross-border liquidity, global macro trade beta, and multiple expansion appetite',
  },
  Capricorn: {
    sectorTag: 'Sovereign Rates & CapEx Value',
    theme: 'institutional underwriting rigor, regulatory/fiscal restraint, and cash-flow compounders',
  },
  Aquarius: {
    sectorTag: 'Compute Grid & Network Scale',
    theme: 'hyperscale compute/power infrastructure, network effects, and systemic liquidity shifts',
  },
  Pisces: {
    sectorTag: 'Monetary Liquidity & Real Assets',
    theme: 'monetary accommodation expectations, correlation breakdown, and precious-metals drift',
  },
};

const ASPECT_GEOMETRY_DESC: Record<AspectType, string> = {
  CONJUNCTION:
    '0° Orbital Fusion — merges both cycles into a single concentrated regime reset and capital-flow inflection.',
  OPPOSITION:
    '180° Polarity Axis — stretches positioning between competing macro poles, triggering culmination or mean-reversion.',
  SQUARE:
    '90° Regime Friction — cross-asset stress test forcing capital reallocation, spread repricing, and volatility expansion.',
  TRINE:
    '120° Structural Flow — low-friction harmonic carry channel supporting trend extension and institutional follow-through.',
  SEXTILE:
    '60° Tactical Channel — constructive rotation window rewarding active sector selection and disciplined execution.',
};

function dedupeTop(items: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
      if (out.length >= max) break;
    }
  }
  return out;
}

export function buildAspectTooltipIntel(
  aspect: ActiveAspect,
  snapshot: EphemerisSnapshot,
): AspectTooltipIntel {
  const bA = snapshot.bodies[aspect.bodyA];
  const bB = snapshot.bodies[aspect.bodyB];
  const profA = BODY_PROFILES[aspect.bodyA];
  const profB = BODY_PROFILES[aspect.bodyB];
  const signA = SIGN_SECTOR_CONTEXT[bA.signName];
  const signB = SIGN_SECTOR_CONTEXT[bB.signName];

  const ids = new Set<BodyId>([aspect.bodyA, aspect.bodyB]);
  const hasSouthNode = ids.has('SouthNode');
  const hasNorthNode = ids.has('NorthNode');
  const hasMalefic = ids.has('Saturn') || ids.has('Pluto') || ids.has('Mars');
  const hasVolatility = ids.has('Uranus') || ids.has('Mars');
  const isEclipsePair =
    Boolean(snapshot.lunar.eclipse) && ids.has('Sun') && ids.has('Moon');

  let directionTone: TooltipDirectionTone = 'ROTATIONAL';
  let directionBadge = '⇄ SELECTIVE ROTATION // DISPERSION';
  let directionRationale = '';

  if (isEclipsePair) {
    directionTone = 'VOLATILE';
    directionBadge = '⚡ ECLIPSE REGIME PIVOT // 3–6M REPRICING';
    directionRationale = `Active ${
      snapshot.lunar.eclipse!.type === 'SOLAR_ECLIPSE' ? 'Solar' : 'Lunar'
    } Eclipse near ${
      snapshot.lunar.eclipse!.nearestNode === 'SouthNode'
        ? 'South Node (de-leveraging)'
        : 'North Node (inflow)'
    } drives a 3–6 month leadership and liquidity regime reset.`;
  } else if (hasNorthNode && hasSouthNode) {
    directionTone = 'ROTATIONAL';
    directionBadge = '⇄ NODAL POLARITY // INFLOW vs. VALUATION DRAIN';
    directionRationale = `180° Lunar Nodal Axis channels 3–6+ month structural inflows toward ☊ ${snapshot.bodies.NorthNode.signName} while auditing crowded consensus multiples in ☋ ${snapshot.bodies.SouthNode.signName}.`;
  } else if (aspect.type === 'TRINE' || aspect.type === 'SEXTILE') {
    if (hasSouthNode) {
      directionTone = 'ROTATIONAL';
      directionBadge = '⇄ ORDERLY ROTATION // CONSENSUS REBALANCE';
      directionRationale = `Soft ${aspect.targetAngle}° geometry allows orderly capital rotation out of crowded ${bA.signName}/${bB.signName} exposures without disorderly liquidation.`;
    } else {
      directionTone = 'BULLISH';
      directionBadge = '↗ PRO-CYCLICAL TAILWIND // TREND EXTENSION';
      directionRationale = `Harmonious ${aspect.targetAngle}° alignment lowers cross-asset volatility and supports constructive institutional risk-taking (${
        aspect.state === 'APPLYING'
          ? 'tailwind strengthening into exact'
          : 'steady carry post-exact'
      }).`;
    }
  } else if (aspect.type === 'SQUARE' || aspect.type === 'OPPOSITION') {
    if (hasVolatility && !ids.has('Saturn')) {
      directionTone = 'VOLATILE';
      directionBadge = '⚡ TWO-WAY CONVEXITY // WHIPSAW & BREAKOUT';
      directionRationale = `Hard ${aspect.targetAngle}° tension injects convexity shocks and stop-run reversals across high-beta and momentum books (${
        aspect.state === 'APPLYING'
          ? 'compression building toward climax'
          : 'post-peak vol digesting'
      }).`;
    } else {
      directionTone = 'BEARISH';
      directionBadge = '↘ RISK-OFF HEADWIND // MULTIPLE & CREDIT TEST';
      directionRationale = `Hard ${aspect.targetAngle}° resistance forces valuation multiple scrutiny, tighter risk budgets, and defensive hedging (${
        aspect.state === 'APPLYING'
          ? 'headwind intensifying into exact'
          : 'acute pressure beginning to clear'
      }).`;
    }
  } else {
    // CONJUNCTION (0°)
    if (hasSouthNode) {
      directionTone = 'BEARISH';
      directionBadge = '↘ VALUATION DRAIN // DE-GROSSING AUDIT';
      directionRationale = `0° South Node fusion triggers a multi-month audit of stretched multiples and crowded positioning in ${bA.signName}.`;
    } else if (hasNorthNode || ids.has('Jupiter')) {
      directionTone = hasMalefic ? 'ROTATIONAL' : 'BULLISH';
      directionBadge = hasMalefic
        ? '⇄ STRUCTURAL RESET // DISCIPLINED ALLOCATION'
        : '↗ LIQUIDITY FUSION // CAPEX & BETA SURGE';
      directionRationale = hasMalefic
        ? `0° cycle reset balances growth appetite against balance-sheet underwriting discipline in ${bA.signName}.`
        : `0° orbital fusion concentrates institutional inflows and thematic re-rating momentum in ${bA.signName}.`;
    } else {
      directionTone = 'VOLATILE';
      directionBadge = '⚡ CYCLE INFLECTION // CONCENTRATED VOLATILITY';
      directionRationale = `0° conjunction concentrates directional energy into an acute inflection pivot in ${bA.signName}.`;
    }
  }

  const sectors = dedupeTop(
    [
      profA.sectors[0],
      profB.sectors[0],
      signA?.sectorTag ?? profA.sectors[1],
      signB?.sectorTag ?? profB.sectors[1],
      profA.sectors[1],
    ].filter(Boolean),
    4,
  );

  const actors = dedupeTop(
    [profA.actors[0], profB.actors[0], profA.actors[1], profB.actors[1]].filter(
      Boolean,
    ),
    3,
  );

  return {
    headline: `${bA.name} ${aspect.symbol} ${bB.name}`,
    directionTone,
    directionBadge,
    directionRationale,
    geometryMechanism: ASPECT_GEOMETRY_DESC[aspect.type],
    sectors,
    actors,
    implication: aspect.marketImplication,
  };
}

export function buildBodyTooltipIntel(
  body: BodyTelemetry,
  snapshot: EphemerisSnapshot,
): BodyTooltipIntel {
  const prof = BODY_PROFILES[body.id];
  const signCtx = SIGN_SECTOR_CONTEXT[body.signName];
  const isVocMoon =
    body.id === 'Moon' && snapshot.lunar.isVoidOfCourse && !snapshot.lunar.eclipse;
  const hasEclipse =
    Boolean(snapshot.lunar.eclipse) &&
    (body.id === 'Sun' ||
      body.id === 'Moon' ||
      body.id === snapshot.lunar.eclipse?.nearestNode);

  let directionTone: TooltipDirectionTone = 'BULLISH';
  let directionBadge = '↗ DIRECT // CONSTRUCTIVE TRACTION';

  if (hasEclipse) {
    directionTone = 'VOLATILE';
    directionBadge = '⚡ ECLIPSE VECTOR // 3–6M REGIME CATALYST';
  } else if (body.stationState !== 'NONE') {
    directionTone = 'VOLATILE';
    directionBadge = `⚡ STATIONING (${body.stationState}) // PIVOT WINDOW`;
  } else if (isVocMoon) {
    directionTone = 'ROTATIONAL';
    directionBadge = `◌ VOID-OF-COURSE // ${snapshot.lunar.vocHoursRemaining?.toFixed(1)}H LOW-CONVICTION DRIFT`;
  } else if (body.id === 'SouthNode') {
    directionTone = 'BEARISH';
    directionBadge = '↘ NODAL DRAIN // 3–6M+ VALUATION AUDIT';
  } else if (body.id === 'NorthNode') {
    directionTone = 'BULLISH';
    directionBadge = '↗ NODAL MAGNET // 3–6M+ CAPITAL INFLOW';
  } else if (body.isRetrograde) {
    directionTone = body.id === 'Venus' || body.id === 'Mars' ? 'BEARISH' : 'ROTATIONAL';
    directionBadge = '↺ RETROGRADE // REPRICING & DIGESTION';
  } else if (body.id === 'Saturn' || body.id === 'Pluto') {
    directionTone = 'ROTATIONAL';
    directionBadge = '⇄ DIRECT // STRUCTURAL UNDERWRITING';
  }

  const motionContext =
    body.id === 'SouthNode'
      ? `Transiting ${body.signName}, auditing ${
          signCtx?.theme ?? 'crowded sector positioning'
        } via 3–6+ month consensus de-grossing and multiple discipline.`
      : body.id === 'NorthNode'
        ? `Transiting ${body.signName}, channeling multi-quarter institutional capital toward ${
            signCtx?.theme ?? 'emerging structural leaders'
          }.`
        : isVocMoon
          ? `Moon at ${body.formattedDMS} makes no further exact Ptolemaic aspects before entering ${snapshot.lunar.nextSignGlyph} ${snapshot.lunar.nextSignShort} — intraday breakouts carry elevated false-move risk.`
          : body.stationState !== 'NONE'
            ? `Near zero angular velocity (${body.degPerDay.toFixed(
                4,
              )}°/d) in ${body.signName} — maximum regime pivot sensitivity across ${
                signCtx?.theme ?? 'aligned sectors'
              }.`
            : body.isRetrograde
              ? `Apparent retrograde motion (${body.degPerDay.toFixed(
                  3,
                )}°/d) through ${body.signName} subjects ${
                  signCtx?.theme ?? 'active exposures'
                } to positioning digestion and valuation re-verification.`
              : `Direct forward velocity (+${body.degPerDay.toFixed(
                  3,
                )}°/d) in ${body.signName} (${body.signElement}) channels active flow into ${
                  signCtx?.theme ?? 'core sector themes'
                }.`;

  const sectors = dedupeTop(
    [signCtx?.sectorTag ?? '', ...prof.sectors].filter(Boolean),
    4,
  );

  const topAspects = snapshot.aspects
    .filter((a) => a.bodyA === body.id || a.bodyB === body.id)
    .sort((a, b) => b.hierarchyWeight - a.hierarchyWeight)
    .slice(0, 3);

  return {
    archetypeRole: prof.archetypeRole,
    cyclePeriod: prof.cyclePeriod,
    directionTone,
    directionBadge,
    signRegimeRead: motionContext,
    sectors,
    actors: prof.actors,
    topAspects,
  };
}
