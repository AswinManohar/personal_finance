# Data model reference

All money is EUR. All dates are `YYYY-MM-DD` calendar dates, compared as
strings (lexicographic order matches date order). "Today" is resolved in
Europe/Berlin unless `--today` overrides it. Interest rates on loans are
**annual nominal percent** (e.g. `7.5` means 7.5%/year); the CLI converts to
monthly internally.

## Expense (`GET /v1/integrations/expenses`)

```
{id, name, amount, category, vendor, isRecurring, recurringFrequency, isSubscription, isEssential, date, created_at, updated_at, deleted}
```

- `recurringFrequency`: `weekly | bi-weekly | monthly | quarterly | yearly | null`. A missing frequency on a recurring row is treated as `monthly`.
- `isSubscription`: `true | false | null`. `null`/missing falls back to a name regex, then a category+cadence heuristic (see `is_subscription` in `pf_math.py`).
- `isEssential`: missing/`null` is treated as `false`.
- A deleted row arrives as a tombstone: `{id, deleted: true, updated_at}` — no other fields. Drop these after taking the latest version per id.
- Feed is paged via `next_cursor`; keep pulling until it's `null`.

## Recurring expansion

A recurring row is stored once, anchored on `date`. To find its actual due
dates in a window `[lo, hi]`:

- `weekly`: anchor + 7·n days
- `bi-weekly`: anchor + 14·n days
- `monthly`: anchor's calendar date, advanced n months
- `quarterly`: advanced 3n months
- `yearly`: advanced 12n months

Month-based steps are computed **from the anchor directly**, not by chaining
one month at a time — a day-31 anchor clamps to the last day of each target
month independently, so Jan 31 → Feb 28/29 → Mar 31 → Apr 30, not Jan 31 →
Feb 28 → Mar 28 → Apr 28. Only occurrences with `date >= anchor` and inside
`[lo, hi]` count.

## `month` vs `spend --month`

These intentionally answer different questions and can disagree:

- **`month`** mirrors the app's This Month card exactly: every recurring row
  counts at its full monthly-equivalent amount (`monthlyAmount`), regardless
  of whether its actual due date this month falls inside `[1st, last]`. This
  answers "what of this month's income is already spoken for".
- **`spend --month YYYY-MM`** (and `spend`'s other windows) counts a
  recurring row only on the due dates its expansion actually produces inside
  the window, at its native (unconverted) amount. A quarterly bill due next
  month contributes €0 to this month's `spend`, but its full monthly-
  equivalent still counts in `month`.

`month` also reports `spent_by_due_date` using the expansion, for comparison.

## Loan

```
{id, name, balance, interestRate, monthlyPayment, termMonths?, installmentsPaid?, lender?}
```

- `currentBalance` prefers the amortisation schedule (`remainingBalance`)
  when `monthlyPayment > 0` and `termMonths > 0`; otherwise falls back to the
  stored `balance`. The CLI labels this per loan as `balance_source`
  (`schedule` or `stored`).
- A payment on a scheduled loan advances `installmentsPaid` (capped at
  `termMonths`). A payment on an unscheduled loan reduces `balance` by the
  payment's principal portion (payment − a month's interest on what's
  owed), floored at 0.

## Stock

```
{id, symbol, quantity, buyPrice, currentPrice?, frequency}
```

- Value = `quantity × (currentPrice || buyPrice)` — `||` not `??`, so a
  `currentPrice` of `0` is treated as "never fetched" and falls back to
  `buyPrice`. Values are therefore cost basis unless someone updated the
  price.
- Selling is FIFO: oldest lot (first in the list) is drawn down first; a lot
  emptied to ~0 is removed.

## PortfolioAsset

```
{id, name, type, currentValue, monthlyInvestment, expectedReturn, expenseRatio, taxRate, frequency}
```

`currentValue` is typed in by hand — no live pricing.

## netWorthData

```
{goldInvestment, otherAssets, remainingLoan, monthlyRecurringSavings, accumulatedSavings}
```

Asset breakdown: `cash = accumulatedSavings`, `gold = goldInvestment`,
`other = otherAssets`, plus computed `stocks` and `mutualFunds`. Liabilities
are `totalLoanBalance` over the loans list, **falling back to
`netWorthData.remainingLoan`** only when there are no loans on file at all
(`components/NetWorth.tsx:36-38`).

## emergencyFund

```
{targetAmount, currentAmount, contributions: [{id, date, amount}]}
```

`runway_months = currentAmount / monthlyEssentials(expenses)`, `null` when
essentials are 0.

## goal

```
{targetAmount, targetDate, sources?: GoalSource[]}
```

`sources` absent means "all of cash, stocks, mutualFunds, gold, other".
