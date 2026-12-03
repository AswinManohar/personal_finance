import { Expense, RecurringFrequency } from '../types';
import { localYmd, monthBounds } from './expenseDate';
import { monthlyAmount, num } from './finance';

export interface ForecastBaselineMonth {
  month: string;
  label: string;
  oneOff: number;
  recurring: number;
  total: number;
  oneOffCount: number;
}

export interface ForecastMonth {
  month: string;
  label: string;
  scheduledRecurring: number;
  expectedVariable: number;
  expectedTotal: number;
  lowTotal: number;
  highTotal: number;
}

export interface ForecastCategory {
  category: string;
  recurringMonthly: number;
  variableMonthly: number;
  forecastMonthly: number;
  sharePct: number;
}

export interface ExpenseForecast {
  asOf: string;
  lookbackMonths: number;
  monthsAhead: number;
  baselineMonths: ForecastBaselineMonth[];
  recurringMonthlyBaseline: number;
  avgVariableMonthly: number;
  expectedMonthlyTotal: number;
  lowMonthlyTotal: number;
  highMonthlyTotal: number;
  activeMonthsCount: number;
  emptyBaselineMonths: string[];
  activeOnlyMonthlyTotal: number | null;
  horizonTotal: number;
  forecastMonths: ForecastMonth[];
  byCategory: ForecastCategory[];
}

export interface ForecastOptions {
  asOf?: Date;
  lookbackMonths?: number;
  monthsAhead?: number;
  owner?: 'all' | 'me' | 'partner';
}

interface YmdParts {
  year: number;
  month: number; // 0-indexed (0..11)
  day: number;
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const FREQ_STEP: Record<RecurringFrequency, readonly ['days' | 'months', number]> = {
  weekly: ['days', 7],
  'bi-weekly': ['days', 14],
  monthly: ['months', 1],
  quarterly: ['months', 3],
  yearly: ['months', 12],
};

const MAX_OCCURRENCE_STEPS = 100_000;

const round2 = (v: number): number => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};

const clampMonths = (value: number | undefined, fallback: number): number => {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(12, Math.max(1, Math.trunc(value)));
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

const daysInMonth = (year: number, monthIndex: number): number =>
  new Date(year, monthIndex + 1, 0).getDate();

const formatYmd = (year: number, monthIndex: number, day: number): string =>
  `${String(year).padStart(4, '0')}-${pad2(monthIndex + 1)}-${pad2(day)}`;

const formatMonthKey = (year: number, monthIndex: number): string =>
  `${String(year).padStart(4, '0')}-${pad2(monthIndex + 1)}`;

const formatMonthLabel = (year: number, monthIndex: number, asOfYear: number): string =>
  year === asOfYear
    ? MONTHS[monthIndex]
    : `${MONTHS[monthIndex]} '${String(year).slice(-2)}`;

const parseYmd = (raw: unknown): YmdParts | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (month < 0 || month > 11) return null;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return null;
  return { year, month, day };
};

const normalizeOwner = (e: Expense): 'me' | 'partner' =>
  e.owner === 'partner' ? 'partner' : 'me';

/**
 * Step a calendar date by `deltaMonths` without day-31 drift.
 * `m` is 0-indexed (0 = Jan .. 11 = Dec).
 */
export const addMonthsClamped = (
  y: number,
  m: number,
  d: number,
  deltaMonths: number,
): YmdParts => {
  const total = y * 12 + m + deltaMonths;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const day = Math.min(d, daysInMonth(year, month));
  return { year, month, day };
};

/**
 * Total scheduled amount of a recurring expense falling inside `[loYmd, hiYmd]`.
 * Matches backend due-date stepping for weekly/bi-weekly/monthly/quarterly/yearly.
 * Falls back to `monthlyAmount(e)` if the expense has no valid `YYYY-MM-DD` anchor date.
 */
export const occurrencesInMonth = (
  e: Expense,
  loYmd: string,
  hiYmd: string,
): number => {
  if (!e.isRecurring) return 0;

  const anchor = parseYmd(e.date);
  if (anchor === null) return monthlyAmount(e);

  const anchorYmd = formatYmd(anchor.year, anchor.month, anchor.day);
  if (anchorYmd > hiYmd) return 0;

  const freq: RecurringFrequency = e.recurringFrequency ?? 'monthly';
  const [kind, step] = FREQ_STEP[freq] ?? FREQ_STEP.monthly;

  let count = 0;
  for (let n = 0; n <= MAX_OCCURRENCE_STEPS; n++) {
    let occYmd: string;
    if (kind === 'days') {
      const dt = new Date(Date.UTC(anchor.year, anchor.month, anchor.day + step * n));
      occYmd = formatYmd(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
    } else {
      const occ = addMonthsClamped(anchor.year, anchor.month, anchor.day, step * n);
      occYmd = formatYmd(occ.year, occ.month, occ.day);
    }

    if (occYmd > hiYmd) break;
    if (occYmd >= loYmd && occYmd >= anchorYmd) {
      count += 1;
    }
  }

  return count * num(e.amount);
};

export const forecastExpenses = (
  expenses: readonly Expense[],
  options?: ForecastOptions,
): ExpenseForecast => {
  const asOfDate = options?.asOf ?? new Date();
  const asOfYmd = localYmd(asOfDate);
  const asOfYear = asOfDate.getFullYear();
  const asOfMonth = asOfDate.getMonth();

  const lookbackMonths = clampMonths(options?.lookbackMonths, 3);
  const monthsAhead = clampMonths(options?.monthsAhead, 3);
  const ownerFilter = options?.owner ?? 'all';

  const filtered = ownerFilter === 'all'
    ? expenses
    : expenses.filter(e => normalizeOwner(e) === ownerFilter);

  const recurringExpenses: Expense[] = [];
  const oneOffExpenses: { expense: Expense; ymd: string; amount: number }[] = [];

  for (const e of filtered) {
    if (e.isRecurring) {
      recurringExpenses.push(e);
    } else {
      const parsed = parseYmd(e.date);
      if (parsed !== null) {
        oneOffExpenses.push({
          expense: e,
          ymd: formatYmd(parsed.year, parsed.month, parsed.day),
          amount: num(e.amount),
        });
      }
    }
  }

  // Baseline months: `lookbackMonths` complete calendar months strictly before `asOf`'s month, oldest first.
  const baselineMonths: ForecastBaselineMonth[] = [];
  const baselineOneOffRaw: number[] = [];
  let totalBaselineOneOff = 0;
  const catBaselineOneOff = new Map<string, number>();

  for (let i = lookbackMonths; i >= 1; i--) {
    const { year, month } = addMonthsClamped(asOfYear, asOfMonth, 1, -i);
    const { lo, hi } = monthBounds(new Date(year, month, 1));

    let oneOff = 0;
    let oneOffCount = 0;
    for (const item of oneOffExpenses) {
      if (item.ymd >= lo && item.ymd <= hi) {
        oneOff += item.amount;
        oneOffCount += 1;
        const cat = item.expense.category || 'Other';
        catBaselineOneOff.set(cat, (catBaselineOneOff.get(cat) ?? 0) + item.amount);
      }
    }

    let recurring = 0;
    for (const rec of recurringExpenses) {
      recurring += occurrencesInMonth(rec, lo, hi);
    }

    baselineOneOffRaw.push(oneOff);
    totalBaselineOneOff += oneOff;

    baselineMonths.push({
      month: formatMonthKey(year, month),
      label: formatMonthLabel(year, month, asOfYear),
      oneOff: round2(oneOff),
      recurring: round2(recurring),
      total: round2(oneOff + recurring),
      oneOffCount,
    });
  }

  let recurringMonthlyBaselineRaw = 0;
  const catRecurring = new Map<string, number>();
  for (const rec of recurringExpenses) {
    const mAmt = monthlyAmount(rec);
    recurringMonthlyBaselineRaw += mAmt;
    const cat = rec.category || 'Other';
    catRecurring.set(cat, (catRecurring.get(cat) ?? 0) + mAmt);
  }

  const avgVariableRaw = totalBaselineOneOff / lookbackMonths;
  const lowVariableRaw = Math.min(...baselineOneOffRaw);
  const highVariableRaw = Math.max(...baselineOneOffRaw);

  const expectedMonthlyRaw = recurringMonthlyBaselineRaw + avgVariableRaw;
  const lowMonthlyRaw = recurringMonthlyBaselineRaw + lowVariableRaw;
  const highMonthlyRaw = recurringMonthlyBaselineRaw + highVariableRaw;

  const emptyBaselineMonths = baselineMonths
    .filter(m => m.oneOffCount === 0)
    .map(m => m.month);
  const activeMonthsCount = lookbackMonths - emptyBaselineMonths.length;
  const activeOnlyMonthlyTotal =
    activeMonthsCount > 0 && activeMonthsCount < lookbackMonths
      ? round2(recurringMonthlyBaselineRaw + totalBaselineOneOff / activeMonthsCount)
      : null;

  // Forecast months: `monthsAhead` calendar months starting at `asOf`'s current month.
  const forecastMonths: ForecastMonth[] = [];
  let horizonTotalRaw = 0;

  for (let i = 0; i < monthsAhead; i++) {
    const { year, month } = addMonthsClamped(asOfYear, asOfMonth, 1, i);
    const { lo, hi } = monthBounds(new Date(year, month, 1));

    let scheduledRecurringRaw = 0;
    for (const rec of recurringExpenses) {
      scheduledRecurringRaw += occurrencesInMonth(rec, lo, hi);
    }

    const expectedTotalRaw = scheduledRecurringRaw + avgVariableRaw;
    horizonTotalRaw += expectedTotalRaw;

    forecastMonths.push({
      month: formatMonthKey(year, month),
      label: formatMonthLabel(year, month, asOfYear),
      scheduledRecurring: round2(scheduledRecurringRaw),
      expectedVariable: round2(avgVariableRaw),
      expectedTotal: round2(expectedTotalRaw),
      lowTotal: round2(scheduledRecurringRaw + lowVariableRaw),
      highTotal: round2(scheduledRecurringRaw + highVariableRaw),
    });
  }

  const allCategories = new Set<string>([
    ...catRecurring.keys(),
    ...catBaselineOneOff.keys(),
  ]);

  const byCategory: ForecastCategory[] = [];
  for (const category of allCategories) {
    const recRaw = catRecurring.get(category) ?? 0;
    const varRaw = (catBaselineOneOff.get(category) ?? 0) / lookbackMonths;
    const forecastRaw = recRaw + varRaw;
    if (forecastRaw <= 0) continue;
    const sharePct = expectedMonthlyRaw > 0 ? (forecastRaw / expectedMonthlyRaw) * 100 : 0;
    byCategory.push({
      category,
      recurringMonthly: round2(recRaw),
      variableMonthly: round2(varRaw),
      forecastMonthly: round2(forecastRaw),
      sharePct: round2(sharePct),
    });
  }

  byCategory.sort((a, b) =>
    b.forecastMonthly !== a.forecastMonthly
      ? b.forecastMonthly - a.forecastMonthly
      : a.category.localeCompare(b.category),
  );

  return {
    asOf: asOfYmd,
    lookbackMonths,
    monthsAhead,
    baselineMonths,
    recurringMonthlyBaseline: round2(recurringMonthlyBaselineRaw),
    avgVariableMonthly: round2(avgVariableRaw),
    expectedMonthlyTotal: round2(expectedMonthlyRaw),
    lowMonthlyTotal: round2(lowMonthlyRaw),
    highMonthlyTotal: round2(highMonthlyRaw),
    activeMonthsCount,
    emptyBaselineMonths,
    activeOnlyMonthlyTotal,
    horizonTotal: round2(horizonTotalRaw),
    forecastMonths,
    byCategory,
  };
};
