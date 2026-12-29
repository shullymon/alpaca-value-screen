# Alpaca value screen

Once a month this checks the 1,000 largest US companies against the value desk's quality rules, using
free SEC annual-report data, and saves the outcome in `results.json`. The Alpaca value desk
(Google Apps Script) reads that file. Google's servers cannot reach the SEC directly.

- **Run it now:** Actions > Monthly value screen > Run workflow (10 to 20 minutes).
- **One-time setup:** Settings > Secrets and variables > Actions > New repository secret, named
  `SEC_CONTACT`, holding an email address. The SEC asks automated tools to identify themselves.
- **Latest-quarter check:** each company's last two reported quarters are compared with a year earlier.
  A warning blocks new buys. It never causes a sale.
- **Add companies:** `extra_tickers.txt`, one ticker per line.
- **Change the rules:** `rules.js`.

If a run fails, the previous results are kept, and the desk stops buying once they are 45 days old.
Never put Alpaca keys in this repository. It does not need them.
