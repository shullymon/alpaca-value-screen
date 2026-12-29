// Screens the largest US companies on SEC annual-report data and writes results.json.
// Runs monthly on GitHub (.github/workflows/screen.yml). The Alpaca value desk reads the result.
'use strict';
const fs = require('fs'), path = require('path');
const { CONFIG, evaluateCompany_, checkQuarter_ } = require('./rules.js');

const OUT = path.join(__dirname, 'results.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** SEC request: names the caller as the SEC asks, stays near 5 a second, retries brief hiccups. */
async function secGet(url, contact) {
  for (let attempt = 1; ; attempt++) {
    await sleep(200);
    let res = null;
    try { res = await fetch(url, { headers: { 'User-Agent': 'AlpacaValueScreen ' + contact }, signal: AbortSignal.timeout(60000) }); }
    catch (e) { if (attempt >= 4) throw new Error('network problem: ' + e.message); }
    if (res && res.ok) return res.json();
    if (res && res.status === 404) throw Object.assign(new Error('not found'), { notFound: true });
    if (res && res.status === 403) throw Object.assign(new Error('the SEC refused the request (403)'), { blocked: true });
    if (attempt >= 4) throw new Error('SEC returned ' + (res && res.status));
    await sleep(3000 * attempt);
  }
}

async function run({ contact, get = secGet, out = OUT, log = console.log, size = CONFIG.UNIVERSE_SIZE }) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact || '')) throw new Error('Add a repository secret named SEC_CONTACT with your email address.');
  const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : { everPassed: [] };
  const extrasFile = path.join(path.dirname(out), 'extra_tickers.txt');
  const extras = fs.existsSync(extrasFile) ? fs.readFileSync(extrasFile, 'utf8').split(/\r?\n/).map(s => s.replace(/#.*/, '').trim().toUpperCase()).filter(Boolean) : [];

  const rows = Object.values(await get('https://www.sec.gov/files/company_tickers.json', contact));
  if (rows.length < 1000) throw new Error('The SEC company list looks incomplete.');
  const seen = {}, list = [];
  const add = r => { if (r && !seen[r.cik_str]) { seen[r.cik_str] = 1; list.push({ ticker: r.ticker, name: r.title, cik: String(r.cik_str).padStart(10, '0') }); } };
  rows.slice(0, size).forEach(add);
  // Always re-check anything that ever passed: the desk may still own it after it leaves the top group.
  extras.concat(old.everPassed || []).forEach(t => add(rows.find(r => r.ticker === t)));

  const results = []; let errors = 0;
  for (const c of list) {
    let r;
    try {
      const sub = await get('https://data.sec.gov/submissions/CIK' + c.cik + '.json', contact);
      const facts = await get('https://data.sec.gov/api/xbrl/companyfacts/CIK' + c.cik + '.json', contact);
      r = evaluateCompany_(facts, Number(sub.sic), null, CONFIG.SCREEN);
      if (r.verdict !== 'SKIP') r.q = checkQuarter_(facts, CONFIG.QUARTER, Date.now());
      r.sic = sub.sicDescription || ''; r.sicCode = Number(sub.sic) || '';
    } catch (e) {
      if (e.blocked) throw e;                                // blocked: stop, do not keep knocking
      if (!e.notFound) errors++;
      r = { verdict: 'SKIP', m: {}, reasons: [e.notFound ? 'No SEC financial data (usually a foreign company traded over the counter)' : 'Could not read SEC data: ' + e.message] };
    }
    results.push({ ticker: c.ticker, name: c.name, verdict: r.verdict, reasons: r.reasons, trap: !!r.trap, sic: r.sic || '', sicCode: r.sicCode || '', m: r.m || {}, q: r.q || null });
    if (results.length % 50 === 0) log(results.length + ' of ' + list.length + ' checked');
  }
  if (errors > list.length * 0.05) throw new Error(errors + ' of ' + list.length + ' companies could not be read. Keeping the previous results.');
  const n = v => results.filter(r => r.verdict === v).length;
  if (!n('PASS') || n('SKIP') > list.length * 0.75) throw new Error('These results look wrong (' + n('PASS') + ' passed, ' + n('SKIP') + ' skipped). Keeping the previous results.');
  const everPassed = [...new Set((old.everPassed || []).concat(results.filter(r => r.verdict === 'PASS').map(r => r.ticker)))].sort();
  fs.writeFileSync(out, JSON.stringify({ format: 1, finished: Date.now(), count: results.length, everPassed, results }, null, 1));
  log('Done: ' + n('PASS') + ' passed, ' + n('NEAR') + ' near misses, ' + n('FAIL') + ' failed, ' + n('SKIP') + ' skipped, ' + errors + ' read errors.');
  const pq = s => results.filter(r => r.verdict === 'PASS' && r.q && r.q.status === s).map(r => r.ticker);
  log('Latest quarter, of those that passed: OK ' + pq('OK').length + '. Warning: ' + (pq('WARN').join(', ') || 'none') + '. Unknown: ' + (pq('UNKNOWN').join(', ') || 'none') + '.');
  log('Passed: ' + results.filter(r => r.verdict === 'PASS').map(r => r.ticker).join(', '));
}

module.exports = { run };
if (require.main === module) run({ contact: process.env.SEC_CONTACT }).catch(e => { console.error('FAILED: ' + e.message); process.exit(1); });
