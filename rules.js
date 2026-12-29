// The value desk's quality rules. Change a number here and the next screen uses it.
'use strict';

const CONFIG = {
  UNIVERSE_SIZE: 1000,       // largest US-listed companies by market value, from the SEC list

  SCREEN: {
    MIN_YEARS: 7,            // need at least 7 annual reports; 10 is used when available
    WINDOW_YEARS: 10,

    // 1. Returns on capital (the moat)
    ROIC_MEDIAN_5Y: 0.15,    // median ROIC over the last 5 years at least 15%
    ROIC_FLOOR_3Y: 0.12,     // and at least 12% in each of the last 3 years

    // 2. Cash generation
    FCF_POSITIVE_SHARE: 0.9, // free cash flow positive in 9 of 10 years
    FCF_CONVERSION_5Y: 0.7,  // 5-year free cash flow at least 70% of 5-year net income

    // 3. Balance sheet (value-trap guard)
    MAX_DEBT_TO_EQUITY: 1.0,      // only counts when net debt is also over 2 years of free cash flow
    DE_NET_DEBT_FCF_GATE: 2.0,    // (buybacks shrink book equity, so debt/equity alone misjudges asset-light firms)
    MAX_NET_DEBT_TO_FCF: 3.0,     // could repay all net debt from 3 years of free cash flow
    MIN_INTEREST_COVER: 8,        // operating income at least 8x interest expense
    MAX_DEBT_GROWTH_GAP: 0.10,    // debt may not grow 10+ points/yr faster than sales

    // 4. Growth
    MIN_REV_CAGR: 0.05,           // sales growth over the window
    MIN_REV_CAGR_5Y: 0.03,        // and still growing recently
    MAX_REV_DOWN_YEARS: 2,
    MIN_REV_VS_PEAK: 0.90,        // latest sales at least 90% of the window's peak
    MIN_EPS_CAGR: 0.07,
    NI_POSITIVE_SHARE: 0.9,

    // 5. Margins (value-trap guard)
    MIN_OP_MARGIN_MEDIAN_5Y: 0.12,
    HIGH_TURNOVER_ROIC: 0.25,     // a thin-margin business (like Costco) passes if its ROIC is at least 25%
    MAX_MARGIN_SLIP: 0.03,        // latest margin no more than 3 points below its 5-year median

    // 6. Owners not diluted
    MAX_SHARE_GROWTH_5Y: 0.02,    // share count may grow at most 2% a year

    // 7. Commodity producers: profits follow commodity prices, so 10 good years can be one boom
    CYCLICAL_SIC: [[1000, 1499], [2900, 2999], [3310, 3399]]   // mining, oil and gas, refining, steel and metals
  },

  // Latest-quarter check. A warning here blocks new buys only; it never causes a sale.
  // It looks at the last two reported quarters together against the same two a year earlier.
  QUARTER: {
    MIN_SALES_GROWTH: 0.03,       // same floor as the 5-year sales rule
    MAX_MARGIN_DROP: 0.02,        // operating or gross margin down more than 2 points
    MAX_PROFIT_DROP: 0.10,        // operating profit down more than 10%
    MAX_NET_DEBT_TO_FCF: 3.0,     // same limit as the annual rule, on the latest balance sheet
    MAX_AGE_DAYS: 200             // the latest quarter must have ended this recently
  }
};

// ---------------------------------------------------------------- the rules (pure functions)

const TAGS_ = {
  rev: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueGoodsNet', 'SalesRevenueServicesNet'],
  ni: ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'],
  eps: ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted'],
  op: ['OperatingIncomeLoss'],
  gp: ['GrossProfit'],
  cogs: ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
  pretax: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic'],
  tax: ['IncomeTaxExpenseBenefit'],
  interest: ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt', 'InterestAndDebtExpense'],
  cfo: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets', 'PaymentsForCapitalImprovements', 'PaymentsToAcquirePropertyPlantAndEquipmentAndIntangibleAssets'],
  shares: ['WeightedAverageNumberOfDilutedSharesOutstanding'],
  ltd: ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities', 'DebtLongtermAndShorttermCombinedAmount'],
  ltdNon: ['LongTermDebtNoncurrent', 'LongTermDebtAndCapitalLeaseObligations'],
  ltdCur: ['LongTermDebtCurrent', 'LongTermDebtAndCapitalLeaseObligationsCurrent', 'DebtCurrent'],
  std: ['ShortTermBorrowings', 'CommercialPaper', 'OtherShortTermBorrowings'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
  cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', 'Cash'],
  sti: ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent'],
  assets: ['Assets'],
  curLiab: ['LiabilitiesCurrent']
};

/**
 * Pull one annual series from SEC company facts.
 * kind 'flow' = a full-year amount (sales, cash flow); 'stock' = a year-end balance.
 * asOf (a date string or null): only use numbers already filed by that date,
 * so a backtest never peeks at reports that came out later.
 * Tags are merged in priority order because companies switch tags over time.
 */
function series_(facts, tags, kind, asOf) {
  const g = (facts.facts || {})['us-gaap'] || {};
  const out = {};
  tags.forEach(tag => {
    const f = g[tag]; if (!f || !f.units) return;
    const unit = f.units.USD || f.units['USD/shares'] || f.units.shares;
    if (!unit) return;
    const best = {};
    unit.forEach(e => {
      if (!/^10-K/.test(e.form || '')) return;
      if (asOf && e.filed > asOf) return;
      if (kind === 'flow') {
        if (!e.start) return;
        const days = (Date.parse(e.end) - Date.parse(e.start)) / 864e5;
        if (days < 350 || days > 380) return;
      } else if (e.start) return;
      const b = best[e.end];
      if (!b || e.filed > b.filed) best[e.end] = e;     // latest filing wins (restated numbers)
    });
    Object.keys(best).forEach(end => { if (!(end in out)) out[end] = best[end].val; });
  });
  return out;
}

function near_(s, end) {
  if (end in s) return s[end];
  const t = Date.parse(end);
  for (const k in s) if (Math.abs(Date.parse(k) - t) <= 12 * 864e5) return s[k];
  return null;
}

const median_ = a => { const b = a.filter(x => x != null && isFinite(x)).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const cagr_ = (a, b, years) => (a > 0 && b > 0 && years > 0) ? Math.pow(b / a, 1 / years) - 1 : null;
const pct_ = x => x == null ? '' : (Math.round(x * 1000) / 10) + '%';

function evaluateCompany_(facts, sic, asOf, R) {
  const res = { verdict: 'FAIL', reasons: [], m: {} };
  const skip = why => { res.verdict = 'SKIP'; res.reasons = [why]; return res; };
  if (sic >= 6000 && sic <= 6799) return skip('Bank, insurer, REIT or fund: returns on capital and debt rules do not fit these');
  if ((R.CYCLICAL_SIC || []).some(([a, b]) => sic >= a && sic <= b)) return skip('Commodity producer (mining, oil, metals): profits follow commodity prices');
  if (!facts.facts || !facts.facts['us-gaap']) return skip('Foreign filer (IFRS reports), not covered yet');

  const S = {};
  Object.keys(TAGS_).forEach(k => {
    const kind = ['ltd', 'ltdNon', 'ltdCur', 'std', 'equity', 'cash', 'sti', 'assets', 'curLiab'].indexOf(k) >= 0 ? 'stock' : 'flow';
    S[k] = series_(facts, TAGS_[k], kind, asOf);
  });
  // fiscal years = the year-ends with reported sales, newest last
  let ends = Object.keys(S.rev).sort();
  // drop year-ends within 300 days of the next (stub periods after a fiscal-year change)
  ends = ends.filter((e, i) => i === ends.length - 1 || Date.parse(ends[i + 1]) - Date.parse(e) > 300 * 864e5);
  ends = ends.slice(-R.WINDOW_YEARS);

  const Y = ends.map(end => {
    const v = k => near_(S[k], end);
    const rev = v('rev'), op0 = v('op'), pretax = v('pretax'), interest = v('interest');
    const cfo = v('cfo'), capex = v('capex');
    let gp = v('gp'); if (gp == null && v('cogs') != null && rev != null) gp = rev - v('cogs');
    const op = op0 != null ? op0 : (pretax != null ? pretax + (interest || 0) : null);
    let debt = v('ltd');
    if (debt == null && (v('ltdNon') != null || v('ltdCur') != null)) debt = (v('ltdNon') || 0) + (v('ltdCur') || 0);
    debt = (debt || 0) + (v('std') || 0);
    const tax = v('tax');
    const rate = (tax != null && pretax > 0) ? Math.min(0.35, Math.max(0, tax / pretax)) : 0.21;
    return { end, rev, ni: v('ni'), eps: v('eps'), op, gp, interest, rate,
      fcf: (cfo != null && capex != null) ? cfo - capex : (cfo != null ? cfo : null),
      shares: v('shares'), debt, equity: v('equity'), cash: v('cash') || 0, sti: v('sti') || 0,
      assets: v('assets'), curLiab: v('curLiab') };
  });

  const n = Y.length;
  // Stock splits: older reports keep pre-split share counts and EPS. Detect the jump and adjust.
  Y.forEach(y => { if (!(y.shares > 0) && y.ni > 0 && y.eps > 0) y.shares = y.ni / y.eps; });  // fill gaps: shares = profit / EPS
  const RATIOS = [1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 50, 1000];
  let f = 1;
  for (let i = n - 1; i >= 1; i--) {
    const a = Y[i - 1].shares, b = Y[i].shares;
    if (a > 0 && b > 0) {
      const r = b / (a * f) > 1 ? b / (a * f) : (a * f) / b, k = RATIOS.find(x => Math.abs(r / x - 1) < 0.07);
      if (k && r > 1.4) f *= (b > a * f ? k : 1 / k);
    }
    if (f !== 1) {
      if (Y[i - 1].shares != null) Y[i - 1].shares *= f;
      if (Y[i - 1].eps != null) Y[i - 1].eps /= f;
      res.m.split = true;
    }
  }
  // per-share earnings: use net income / diluted shares where both exist (consistent across splits)
  Y.forEach(y => { if (y.ni != null && y.shares > 0) y.eps = y.ni / y.shares; });
  res.m.years = n;
  res.m.lastYear = n ? Y[n - 1].end : '';
  const foreign = JSON.stringify(Object.values(facts.facts['us-gaap']).slice(0, 40).map(f => Object.values(f.units || {})[0] || []).map(a => a.slice(-3).map(e => e.form))).match(/20-F|40-F|6-K/);
  if (!n && foreign) return skip('Foreign filer (20-F/40-F reports), not covered yet');
  if (n < R.MIN_YEARS) return skip(n ? 'Only ' + n + ' years of annual reports (need ' + R.MIN_YEARS + ')' : 'No annual history under this SEC filer (the company may have reorganized under a new ID)');
  if (Y.filter(y => y.fcf != null).length < R.MIN_YEARS) return skip('Cash flow statements missing in the SEC data');

  const fails = [], trap = [];
  const fail = (msg, isTrap) => { fails.push(msg); if (isTrap) trap.push(msg); };
  const last = Y[n - 1], k5 = Y.slice(-5), k3 = Y.slice(-3);

  // 1. ROIC
  const ic = y => {
    let c = (y.debt || 0) + (y.equity || 0) - y.cash;
    if (y.equity == null || !(c > 0.1 * (y.assets || 0))) c = (y.assets || 0) - (y.curLiab || 0) - y.cash; // capital employed fallback
    return c > 0 ? c : null;
  };
  const roic = Y.map((y, i) => {
    if (y.op == null) return null;
    const a = ic(y), b = i ? ic(Y[i - 1]) : null, cap = (a && b) ? (a + b) / 2 : a;
    return cap ? y.op * (1 - y.rate) / cap : null;
  });
  const roic5 = median_(roic.slice(-5)), roic3min = Math.min.apply(null, roic.slice(-3).map(x => x == null ? -1 : x));
  res.m.roic5 = roic5; res.m.roic3min = roic3min;
  if (roic5 == null) fail('Return on capital cannot be measured');
  else if (roic5 < R.ROIC_MEDIAN_5Y) fail('Return on capital ' + pct_(roic5) + ' (5-yr median) is below ' + pct_(R.ROIC_MEDIAN_5Y));
  else if (roic3min < R.ROIC_FLOOR_3Y) fail('Return on capital dipped to ' + pct_(roic3min) + ' in the last 3 years', true);

  // 2. Free cash flow
  const fcfYears = Y.filter(y => y.fcf != null), fcfPos = fcfYears.filter(y => y.fcf > 0).length;
  res.m.fcfPos = fcfPos + ' of ' + fcfYears.length;
  if (fcfPos / fcfYears.length < R.FCF_POSITIVE_SHARE) fail('Free cash flow positive in only ' + res.m.fcfPos + ' years');
  if (k3.some(y => !(y.fcf > 0))) fail('Free cash flow negative in the last 3 years', true);
  const sumF = k5.reduce((s, y) => s + (y.fcf || 0), 0), sumN = k5.reduce((s, y) => s + (y.ni || 0), 0);
  res.m.fcfConv = sumN > 0 ? sumF / sumN : null;
  if (sumN > 0 && sumF / sumN < R.FCF_CONVERSION_5Y) fail('Only ' + pct_(sumF / sumN) + ' of profits turned into free cash (5 yrs)');

  // 3. Balance sheet
  const netDebt = last.debt - last.cash - last.sti, avgF3 = k3.reduce((s, y) => s + (y.fcf || 0), 0) / 3;
  res.m.netDebtFcf = avgF3 > 0 ? netDebt / avgF3 : null;
  res.m.de = last.equity > 0 ? last.debt / last.equity : null;
  if (netDebt > 0 && (avgF3 <= 0 || netDebt / avgF3 > R.MAX_NET_DEBT_TO_FCF)) fail('Net debt is ' + (avgF3 > 0 ? (netDebt / avgF3).toFixed(1) + ' years' : 'more than') + ' of free cash flow (max ' + R.MAX_NET_DEBT_TO_FCF + ')', true);
  if (last.equity > 0 && last.debt / last.equity > R.MAX_DEBT_TO_EQUITY && netDebt > 0 && !(avgF3 > 0 && netDebt / avgF3 <= R.DE_NET_DEBT_FCF_GATE)) fail('Debt is ' + (last.debt / last.equity).toFixed(2) + 'x equity (max ' + R.MAX_DEBT_TO_EQUITY + ')', true);
  if (!(last.equity > 0) && netDebt > 0) res.m.negEquity = true;   // buybacks can push equity negative; judged on cash flow instead
  const cover = (last.interest > 0 && last.op != null) ? last.op / last.interest : null;
  res.m.cover = cover;
  if (cover != null && netDebt > 0 && cover < R.MIN_INTEREST_COVER) fail('Operating income covers interest only ' + cover.toFixed(1) + 'x (min ' + R.MIN_INTEREST_COVER + ')', true);
  const d0 = Y[n - 6] ? Y[n - 6].debt : null;
  if (netDebt > 0 && d0 > 0 && last.debt > 0 && Y[n - 6].rev > 0) {
    const gap = cagr_(d0, last.debt, 5) - cagr_(Y[n - 6].rev, last.rev, 5);
    res.m.debtGap = gap;
    if (gap > R.MAX_DEBT_GROWTH_GAP) fail('Debt grew ' + pct_(gap) + '/yr faster than sales over 5 years', true);
  }

  // 4. Growth
  const span = (Date.parse(last.end) - Date.parse(Y[0].end)) / (365.25 * 864e5);
  const revC = cagr_(Y[0].rev, last.rev, span), rev5 = cagr_(Y[n - 6] ? Y[n - 6].rev : Y[0].rev, last.rev, Math.min(5, span));
  res.m.revCagr = revC; res.m.rev5 = rev5;
  if (revC == null || revC < R.MIN_REV_CAGR) fail('Sales grew ' + pct_(revC) + '/yr (min ' + pct_(R.MIN_REV_CAGR) + ')');
  if (rev5 != null && rev5 < R.MIN_REV_CAGR_5Y) fail('Sales growth stalled: ' + pct_(rev5) + '/yr over 5 years', true);
  const downs = Y.slice(1).filter((y, i) => y.rev < Y[i].rev).length;
  if (downs > R.MAX_REV_DOWN_YEARS) fail('Sales fell in ' + downs + ' of ' + (n - 1) + ' years');
  const peak = Math.max.apply(null, Y.map(y => y.rev || 0));
  if (last.rev < R.MIN_REV_VS_PEAK * peak) fail('Sales are ' + pct_(1 - last.rev / peak) + ' below their peak', true);
  let epsYears = Y.filter(y => y.eps != null), perShare = true;
  if (epsYears.length < R.MIN_YEARS) { epsYears = Y.filter(y => y.ni != null).map(y => ({ end: y.end, eps: y.ni })); perShare = false; res.m.epsIsProfit = true; }
  const epsC = epsYears.length >= R.MIN_YEARS ? cagr_(epsYears[0].eps, epsYears[epsYears.length - 1].eps, (Date.parse(epsYears[epsYears.length - 1].end) - Date.parse(epsYears[0].end)) / (365.25 * 864e5)) : null;
  res.m.epsCagr = epsC;
  const epsWord = perShare ? 'Earnings per share' : 'Net profit';
  if (epsC == null) fail(epsWord + ' growth cannot be measured (missing or negative at the start)');
  else if (epsC < R.MIN_EPS_CAGR) fail(epsWord + ' grew ' + pct_(epsC) + '/yr (min ' + pct_(R.MIN_EPS_CAGR) + ')');
  const niY = Y.filter(y => y.ni != null), niPos = niY.filter(y => y.ni > 0).length;
  if (niPos / niY.length < R.NI_POSITIVE_SHARE || !(last.ni > 0)) fail('Lost money in ' + (niY.length - niPos) + ' of ' + niY.length + ' years' + (last.ni > 0 ? '' : ', including the latest'), true);

  // 5. Margins
  const om = Y.map(y => (y.op != null && y.rev) ? y.op / y.rev : null);
  const om5 = median_(om.slice(-5)), omLast = om[n - 1];
  res.m.om5 = om5; res.m.omLast = omLast;
  if (om5 == null || (om5 < R.MIN_OP_MARGIN_MEDIAN_5Y && !(roic5 >= R.HIGH_TURNOVER_ROIC))) fail('Operating margin ' + pct_(om5) + ' (5-yr median) is below ' + pct_(R.MIN_OP_MARGIN_MEDIAN_5Y));
  if (om5 != null && omLast != null && omLast < om5 - R.MAX_MARGIN_SLIP) fail('Operating margin slipped to ' + pct_(omLast) + ' from a ' + pct_(om5) + ' median', true);
  const o3 = om.slice(-4);
  if (o3.length === 4 && o3.every(x => x != null) && o3[1] < o3[0] && o3[2] < o3[1] && o3[3] < o3[2] && o3[0] - o3[3] > 0.02) fail('Operating margin fell 3 years in a row', true);
  const gm = Y.map(y => (y.gp != null && y.rev) ? y.gp / y.rev : null), gm5 = median_(gm.slice(-5)), gmLast = gm[n - 1];
  res.m.gmLast = gmLast;
  if (gm5 != null && gmLast != null && gmLast < gm5 - R.MAX_MARGIN_SLIP) fail('Gross margin slipped to ' + pct_(gmLast) + ' from a ' + pct_(gm5) + ' median', true);

  // 6. Dilution
  const sh0 = Y[n - 6] ? Y[n - 6].shares : null;
  const shG = (sh0 > 0 && last.shares > 0) ? cagr_(sh0, last.shares, 5) : null;
  res.m.shareGrowth = shG;
  if (shG != null && shG > R.MAX_SHARE_GROWTH_5Y) fail('Share count grew ' + pct_(shG) + '/yr (owners diluted)');

  res.reasons = fails;
  res.trap = trap.length > 0;
  res.verdict = !fails.length ? 'PASS' : (fails.length === 1 && !trap.length ? 'NEAR' : 'FAIL');
  return res;
}

// ---------------------------------------------------------------- latest-quarter check

const dayMs_ = 864e5;
const days_ = (a, b) => (Date.parse(b) - Date.parse(a)) / dayMs_;

/** Every reported amount for one tag, from 10-Q and 10-K filings; the latest filing wins. */
function entries_(facts, tag) {
  const f = ((facts.facts || {})['us-gaap'] || {})[tag];
  if (!f || !f.units) return [];
  const unit = f.units.USD || f.units.shares || [], best = {};
  unit.forEach(e => {
    if (!/^10-[QK]/.test(e.form || '')) return;
    const k = (e.start || '') + '|' + e.end;
    if (!best[k] || e.filed > best[k].filed) best[k] = e;
  });
  return Object.values(best);
}

/**
 * Single-quarter amounts for one tag: {end: {val, days}}. Uses the reported quarter when there is
 * one; otherwise subtracts year-to-date totals (companies rarely report the fourth quarter alone).
 */
function quarters_(facts, tag) {
  const es = entries_(facts, tag).filter(e => e.start), out = {};
  es.forEach(e => { const d = days_(e.start, e.end); if (d >= 75 && d <= 120) out[e.end] = { val: e.val, days: d }; });
  es.forEach(e => {
    if (out[e.end] || days_(e.start, e.end) <= 120) return;
    const prev = es.filter(x => x.start === e.start && days_(x.end, e.end) >= 75 && days_(x.end, e.end) <= 120)[0];
    if (prev) out[e.end] = { val: e.val - prev.val, days: days_(prev.end, e.end) };
  });
  return out;
}

/** The last two quarters and the same two a year earlier, always from one tag so they compare fairly. */
function twoQuarters_(facts, tags) {
  let best = null;
  tags.forEach(tag => {
    const q = quarters_(facts, tag), ends = Object.keys(q).sort();
    const at = (target, len) => ends.find(e => Math.abs(days_(e, target)) <= 12 && Math.abs(q[e].days - len) <= 12);
    const end = ends[ends.length - 1];
    if (!end || (best && best.end >= end)) return;
    const back = (e, n) => new Date(Date.parse(e) - n * dayMs_).toISOString().slice(0, 10);
    const e2 = ends.filter(e => e < end && Math.abs(days_(e, end) - q[end].days) <= 12)[0];
    if (!e2) return;
    const p1 = at(back(end, 364), q[end].days), p2 = at(back(e2, 364), q[e2].days);
    if (!p1 || !p2) return;
    best = { end, e2, p1, p2, now: q[end].val + q[e2].val, then: q[p1].val + q[p2].val, tag };
  });
  return best;
}

/** Trailing 12 months for one tag list: the last year plus this year to date minus last year to date. */
function trailing12_(facts, tags) {
  let best = null;
  tags.forEach(tag => {
    const es = entries_(facts, tag).filter(e => e.start), len = e => days_(e.start, e.end);
    const latest = es.reduce((a, e) => !a || e.end > a.end || (e.end === a.end && len(e) > len(a)) ? e : a, null);
    if (!latest || (best && best.end >= latest.end)) return;
    if (len(latest) >= 350 && len(latest) <= 380) { best = { end: latest.end, val: latest.val }; return; }
    const year = es.find(e => len(e) >= 350 && len(e) <= 380 && Math.abs(days_(e.end, latest.start)) <= 5);
    const old = es.find(e => Math.abs(days_(e.end, latest.end) - 364) <= 12 && Math.abs(len(e) - len(latest)) <= 12);
    if (year && old) best = { end: latest.end, val: year.val + latest.val - old.val };
  });
  return best;
}

/** Newest balance-sheet amount for a tag list. */
function latestBalance_(facts, tags, end) {
  for (const tag of tags) {
    const e = entries_(facts, tag).find(x => !x.start && x.end === end);
    if (e) return e.val;
  }
  return null;
}

/** Warning signs in the newest quarterly reports. status: OK, WARN, or UNKNOWN (data missing). */
function checkQuarter_(facts, Q, now) {
  const out = { status: 'UNKNOWN', end: '', reasons: [] };
  const rev = twoQuarters_(facts, TAGS_.rev);
  if (!rev || !(rev.then > 0) || !(rev.now > 0)) { out.reasons.push('Quarterly sales could not be read'); return out; }
  out.end = rev.end;
  const age = (now - Date.parse(rev.end)) / dayMs_;
  if (age > Q.MAX_AGE_DAYS) { out.reasons.push('No quarterly report in the last ' + Q.MAX_AGE_DAYS + ' days (latest quarter ended ' + rev.end + ')'); return out; }
  const warn = [];
  out.salesGrowth = rev.now / rev.then - 1;
  if (out.salesGrowth < Q.MIN_SALES_GROWTH) warn.push((out.salesGrowth < 0 ? 'Sales fell ' + pct_(-out.salesGrowth) : 'Sales grew only ' + pct_(out.salesGrowth)) + ' over the last two quarters (min ' + pct_(Q.MIN_SALES_GROWTH) + ')');

  const same = x => x && x.end === rev.end && x.e2 === rev.e2 && x.p1 === rev.p1 && x.p2 === rev.p2;
  let op = twoQuarters_(facts, TAGS_.op);
  if (!same(op)) op = twoQuarters_(facts, TAGS_.pretax);
  if (!same(op)) { out.reasons.push('Quarterly operating profit could not be read'); if (!warn.length) return out; }
  else {
    out.margin = op.now / rev.now; out.marginChange = out.margin - op.then / rev.then;
    if (op.now <= 0) warn.push('Operating loss over the last two quarters');
    else {
      if (out.marginChange < -Q.MAX_MARGIN_DROP) warn.push('Operating margin fell to ' + pct_(out.margin) + ' from ' + pct_(op.then / rev.then) + ' a year earlier');
      if (op.then > 0) { out.profitGrowth = op.now / op.then - 1; if (out.profitGrowth < -Q.MAX_PROFIT_DROP) warn.push('Operating profit fell ' + pct_(-out.profitGrowth) + ' over the last two quarters'); }
    }
  }
  const gp = twoQuarters_(facts, TAGS_.gp), cg = twoQuarters_(facts, TAGS_.cogs);
  const gm = same(gp) ? [gp.now / rev.now, gp.then / rev.then] : same(cg) ? [1 - cg.now / rev.now, 1 - cg.then / rev.then] : null;
  if (gm) { out.grossChange = gm[0] - gm[1]; if (out.grossChange < -Q.MAX_MARGIN_DROP) warn.push('Gross margin fell to ' + pct_(gm[0]) + ' from ' + pct_(gm[1]) + ' a year earlier'); }

  const cfo = trailing12_(facts, TAGS_.cfo), capex = trailing12_(facts, TAGS_.capex);
  if (cfo && cfo.end === rev.end) {
    const fcf = cfo.val - (capex && capex.end === rev.end ? capex.val : 0);
    out.fcf12 = fcf;
    if (fcf <= 0) warn.push('Free cash flow was negative over the last 12 months');
    else {
      const b = k => latestBalance_(facts, TAGS_[k], rev.end);
      let debt = b('ltd');
      if (debt == null && (b('ltdNon') != null || b('ltdCur') != null)) debt = (b('ltdNon') || 0) + (b('ltdCur') || 0);
      if (debt != null) {
        const net = debt + (b('std') || 0) - (b('cash') || 0) - (b('sti') || 0);
        out.netDebtFcf = net / fcf;
        if (out.netDebtFcf > Q.MAX_NET_DEBT_TO_FCF) warn.push('Net debt is now ' + out.netDebtFcf.toFixed(1) + ' years of free cash flow (max ' + Q.MAX_NET_DEBT_TO_FCF + ')');
      }
    }
  }
  out.status = warn.length ? 'WARN' : 'OK';
  out.reasons = warn.concat(out.reasons);
  return out;
}

module.exports = { CONFIG, evaluateCompany_, series_, checkQuarter_, quarters_, trailing12_ };
