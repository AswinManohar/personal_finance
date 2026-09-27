---
name: personal-finance
description: Answer questions about the user's personal finances — spending over any window, monthly budget, loans, stocks, portfolio, emergency fund, net worth, income, recurring bills, subscriptions — with exact numbers computed from their Cashflow finance app (FinanceFlow API). Also records loan payments and stock trades on request. Triggers on "how much did I spend", "what's my loan balance", "how much do I owe", "net worth", "emergency fund", "runway", "subscriptions", "recurring bills", "I paid my loan", "I bought/sold stock", "update my loan/stock".
version: 1.0.0
author: Aswin Manohar
platforms: [linux, macos]
prerequisites:
  commands: [python3]
required_environment_variables:
  - name: PF_INTEGRATION_TOKEN
    prompt: "Cashflow integration token"
    help: "Settings → Integrations → tick 'Can edit loans & stocks' → Generate Token"
    required_for: "every command; write commands need a read_write scoped token"
  - name: PF_API_BASE
    optional: true  # pf.py defaults to the Railway URL; set only to point elsewhere
    prompt: "Cashflow API base URL (optional)"
    help: "Leave blank to use the default production URL"
    required_for: "pointing at a non-default deployment"
metadata:
  hermes:
    tags: [Finance, Budget, Loans, Stocks, NetWorth, Expenses, Personal]
---

# Personal Finance

Exact-number answers about the user's finances, and safe edits to their loans
and stocks, backed by a stdlib Python CLI that talks to the Cashflow
integration API. Money is computed with `Decimal`; nothing here is estimated.

## When to Use

Any question about spending, budget, loans, stocks, portfolio, emergency
fund, net worth, income, recurring bills or subscriptions. Any request to
record a loan payment, add/update/remove a loan, or buy/sell/update a stock
position.

## Locating the Skill Directory

Commands below are relative to this skill's own directory (wherever Hermes
installed it, typically `~/.hermes/skills/finance/personal-finance` — resolve
it from the skill's own path, not a hardcoded guess). `cd` there, or prefix
`scripts/pf.py` with the absolute path, before running anything.

## Quick Reference

| Question | Command |
|---|---|
| "How much did I spend in the last 4 days?" | `python3 scripts/pf.py spend --last 4d` |
| "...last 7 weeks, by category?" | `python3 scripts/pf.py spend --last 7w --by category` |
| "...last 3 calendar weeks?" | `python3 scripts/pf.py spend --last 3w --calendar` |
| "What's this month's budget?" | `python3 scripts/pf.py month` |
| "How much do I owe / loan balances?" | `python3 scripts/pf.py loans` |
| "What stocks do I hold?" | `python3 scripts/pf.py stocks` |
| "Portfolio value?" | `python3 scripts/pf.py portfolio` |
| "Emergency fund / runway?" | `python3 scripts/pf.py emergency-fund` |
| "Net worth?" | `python3 scripts/pf.py networth --history` |
| "Income?" | `python3 scripts/pf.py income` |
| "Recurring bills / subscriptions?" | `python3 scripts/pf.py recurring` / `subscriptions` |
| "Did I spend anything on X?" | `python3 scripts/pf.py find "X" --last 3m` |
| "Give me the full picture" | `python3 scripts/pf.py snapshot` |
| "I paid this month's car loan" | `python3 scripts/pf.py loan pay "car loan" --dry-run` then re-run without `--dry-run` |
| "I bought 2 AAPL at 150" | `python3 scripts/pf.py stock buy AAPL 2 150 --dry-run` then confirm |

## Procedure

### Reading

1. Always run a command — never compute totals, averages, or windows
   yourself. The CLI owns all arithmetic.
2. Quote the `window` and `notes[]` fields back to the user; they state the
   exact dates used and any assumption made (e.g. how a recurring row was
   counted).
3. Say amounts in euros ("€"), to 2 decimal places as the CLI prints them.
4. If a command errors (JSON `{"error": ...}` on stderr, non-zero exit),
   report the error message — don't retry with guessed arguments.

### Writing (loans, stocks)

1. **Resolve the item.** Use the loan's name or the stock's symbol as given;
   the CLI matches case-insensitively, exact match first then a unique
   substring. If it reports multiple or zero matches, show the candidates
   and ask which one.
2. **Run with `--dry-run` first.** Every write subcommand accepts it — it
   computes `{before, after, effect}` locally without sending anything.
3. **Show the before and after in plain words** (e.g. "Sparkasse loan:
   €4,500.00 → €4,250.00 after this payment").
4. **Execute only after an explicit yes** from the user — re-run the exact
   same command without `--dry-run`.
5. **Report the server's result** (`before`/`after` from the live API), not
   the dry-run numbers, as the source of truth for what happened.
6. **Never retry a failed write blindly.** A write can fail (wrong id, over
   the term, overselling shares); surface the error and let the user decide.

## Pitfalls

- Stock values are **cost basis** unless `currentPrice` was explicitly
  updated (`stock price SYMBOL PRICE`) — a stock nobody has priced recently
  shows its buy price.
- Mutual-fund / portfolio values are typed in by hand, not fetched live.
- Expense captures still pending on the phone are not yet synced to this
  data; very recent spending may be missing.
- Recurring items are counted **by due date** in `spend`/`find`, but `month`
  counts every recurring row at its full monthly-equivalent regardless of
  which day it's due — that's intentional (matches the app's This Month
  card) and the two totals can legitimately differ; `month` explains this in
  its own `notes[]`.
- Net-worth history snapshots are recorded by hand, not derived live from
  today's numbers.
- If the app is open on a device at the same moment a write happens here,
  an edit made in the app can win and silently override this write. If a
  loan/stock write doesn't seem to have stuck, check with `loans`/`stocks`
  again before retrying.

## Verification

After any write, run the matching read command (`loans`, `stocks`) and
confirm the number changed as reported. For anything higher-stakes than a
routine payment, ask the user to double-check in the app.
