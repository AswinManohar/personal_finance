import { describe, it, expect } from 'vitest';
import { Expense, ExpenseCategory } from '../../types';
import {
  addMonthsClamped,
  forecastExpenses,
  occurrencesInMonth,
} from '../../utils/expenseForecast';

const makeExpense = (overrides: Partial<Expense> & Pick<Expense, 'id' | 'name' | 'amount' | 'date'>): Expense => ({
  category: ExpenseCategory.OTHER,
  isRecurring: false,
  ...overrides,
});

describe('expenseForecast', () => {
  it('computes 3 complete baseline months, 3 forecast months, range, and category shares', () => {
    // asOf = Dec 15, 2026 -> baseline: Sep, Oct, Nov 2026; forecast: Dec 2026, Jan '27, Feb '27
    const asOf = new Date(2026, 11, 15);
    const expenses: Expense[] = [
      makeExpense({
        id: 'rent',
        name: 'Rent',
        amount: 1200,
        category: ExpenseCategory.HOUSING,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: '2026-01-01',
      }),
      makeExpense({
        id: 'sep-food',
        name: 'Sep groceries',
        amount: 300,
        category: ExpenseCategory.FOOD,
        date: '2026-09-12',
      }),
      makeExpense({
        id: 'oct-food',
        name: 'Oct groceries',
        amount: 450,
        category: ExpenseCategory.FOOD,
        date: '2026-10-18',
      }),
      makeExpense({
        id: 'oct-train',
        name: 'Oct train',
        amount: 150,
        category: ExpenseCategory.TRANSPORT,
        date: '2026-10-22',
      }),
      makeExpense({
        id: 'nov-food',
        name: 'Nov groceries',
        amount: 300,
        category: ExpenseCategory.FOOD,
        date: '2026-11-05',
      }),
      // Current-month one-off should NOT be included in baseline
      makeExpense({
        id: 'dec-food',
        name: 'Dec groceries',
        amount: 999,
        category: ExpenseCategory.FOOD,
        date: '2026-12-03',
      }),
    ];

    const result = forecastExpenses(expenses, { asOf });

    expect(result.asOf).toBe('2026-12-15');
    expect(result.lookbackMonths).toBe(3);
    expect(result.monthsAhead).toBe(3);

    expect(result.baselineMonths.map(m => m.month)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(result.baselineMonths.map(m => m.label)).toEqual(['Sep', 'Oct', 'Nov']);
    expect(result.baselineMonths.map(m => m.oneOff)).toEqual([300, 600, 300]);
    expect(result.baselineMonths.map(m => m.recurring)).toEqual([1200, 1200, 1200]);
    expect(result.baselineMonths.map(m => m.total)).toEqual([1500, 1800, 1500]);
    expect(result.baselineMonths.map(m => m.oneOffCount)).toEqual([1, 2, 1]);

    // Variable avg = (300 + 600 + 300) / 3 = 400; low = 300, high = 600
    expect(result.recurringMonthlyBaseline).toBe(1200);
    expect(result.avgVariableMonthly).toBe(400);
    expect(result.expectedMonthlyTotal).toBe(1600);
    expect(result.lowMonthlyTotal).toBe(1500);
    expect(result.highMonthlyTotal).toBe(1800);
    expect(result.activeMonthsCount).toBe(3);
    expect(result.emptyBaselineMonths).toEqual([]);
    expect(result.activeOnlyMonthlyTotal).toBeNull();
    expect(result.horizonTotal).toBe(4800);

    expect(result.forecastMonths).toEqual([
      {
        month: '2026-12',
        label: 'Dec',
        scheduledRecurring: 1200,
        expectedVariable: 400,
        expectedTotal: 1600,
        lowTotal: 1500,
        highTotal: 1800,
      },
      {
        month: '2027-01',
        label: "Jan '27",
        scheduledRecurring: 1200,
        expectedVariable: 400,
        expectedTotal: 1600,
        lowTotal: 1500,
        highTotal: 1800,
      },
      {
        month: '2027-02',
        label: "Feb '27",
        scheduledRecurring: 1200,
        expectedVariable: 400,
        expectedTotal: 1600,
        lowTotal: 1500,
        highTotal: 1800,
      },
    ]);

    // Categories: Housing 1200 (75%), Food (300+450+300)/3 = 350 (21.88%), Transport 150/3 = 50 (3.13%)
    expect(result.byCategory).toEqual([
      {
        category: 'Housing',
        recurringMonthly: 1200,
        variableMonthly: 0,
        forecastMonthly: 1200,
        sharePct: 75,
      },
      {
        category: 'Food',
        recurringMonthly: 0,
        variableMonthly: 350,
        forecastMonthly: 350,
        sharePct: 21.88,
      },
      {
        category: 'Transport',
        recurringMonthly: 0,
        variableMonthly: 50,
        forecastMonthly: 50,
        sharePct: 3.13,
      },
    ]);
  });

  it('clamps day-31 recurring monthly bills without drifting across short months', () => {
    expect(addMonthsClamped(2026, 0, 31, 1)).toEqual({ year: 2026, month: 1, day: 28 });
    expect(addMonthsClamped(2026, 0, 31, 2)).toEqual({ year: 2026, month: 2, day: 31 });
    expect(addMonthsClamped(2026, 0, 31, 3)).toEqual({ year: 2026, month: 3, day: 30 });
    // Leap year check: 2028-02 has 29 days
    expect(addMonthsClamped(2028, 0, 31, 1)).toEqual({ year: 2028, month: 1, day: 29 });

    const bill = makeExpense({
      id: 'month-end',
      name: 'Month-end bill',
      amount: 250,
      category: ExpenseCategory.UTILITIES,
      isRecurring: true,
      recurringFrequency: 'monthly',
      date: '2026-01-31',
    });

    expect(occurrencesInMonth(bill, '2026-02-01', '2026-02-28')).toBe(250);
    expect(occurrencesInMonth(bill, '2026-03-01', '2026-03-31')).toBe(250);
    expect(occurrencesInMonth(bill, '2026-04-01', '2026-04-30')).toBe(250);

    const forecast = forecastExpenses([bill], {
      asOf: new Date(2026, 1, 10), // Feb 10, 2026 -> forecasts Feb, Mar, Apr
      monthsAhead: 3,
    });
    expect(forecast.forecastMonths.map(m => m.scheduledRecurring)).toEqual([250, 250, 250]);
  });

  it('places yearly and quarterly recurring bills in their exact future forecast months', () => {
    const asOf = new Date(2026, 11, 5); // Dec 2026
    const expenses: Expense[] = [
      makeExpense({
        id: 'car-ins',
        name: 'Car Insurance',
        amount: 1200,
        category: ExpenseCategory.OTHER,
        isRecurring: true,
        recurringFrequency: 'yearly',
        date: '2026-01-15',
      }),
      makeExpense({
        id: 'water',
        name: 'Water Quarterly',
        amount: 180,
        category: ExpenseCategory.UTILITIES,
        isRecurring: true,
        recurringFrequency: 'quarterly',
        date: '2026-08-10', // hits Aug 2026, Nov 2026, Feb 2027, May 2027
      }),
      makeExpense({
        id: 'no-date-sub',
        name: 'Legacy Sub',
        amount: 24,
        category: ExpenseCategory.ENTERTAINMENT,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: '', // invalid anchor -> falls back to monthlyAmount (24)
      }),
    ];

    const result = forecastExpenses(expenses, { asOf, monthsAhead: 3 });

    // Recurring baseline = 1200/12 + 180/3 + 24 = 100 + 60 + 24 = 184
    expect(result.recurringMonthlyBaseline).toBe(184);

    // Scheduled recurring by forecast month:
    // Dec 2026: only Legacy Sub (24)
    // Jan 2027: Car Insurance (1200) + Legacy Sub (24) = 1224
    // Feb 2027: Water Quarterly (180) + Legacy Sub (24) = 204
    expect(result.forecastMonths.map(m => m.month)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(result.forecastMonths.map(m => m.scheduledRecurring)).toEqual([24, 1224, 204]);
    expect(result.horizonTotal).toBe(1452);
  });

  it('reports emptyBaselineMonths and activeOnlyMonthlyTotal when some baseline months lack one-offs', () => {
    const asOf = new Date(2026, 11, 10); // baseline: Sep, Oct, Nov 2026
    const expenses: Expense[] = [
      makeExpense({
        id: 'rent',
        name: 'Rent',
        amount: 1000,
        category: ExpenseCategory.HOUSING,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: '2026-01-01',
      }),
      // Sep has NO one-off expenses
      makeExpense({
        id: 'oct-1',
        name: 'Oct spend',
        amount: 600,
        category: ExpenseCategory.FOOD,
        date: '2026-10-10',
      }),
      makeExpense({
        id: 'nov-1',
        name: 'Nov spend',
        amount: 900,
        category: ExpenseCategory.FOOD,
        date: '2026-11-12',
      }),
    ];

    const result = forecastExpenses(expenses, { asOf });

    expect(result.emptyBaselineMonths).toEqual(['2026-09']);
    expect(result.activeMonthsCount).toBe(2);
    // 3-month average variable = (0 + 600 + 900) / 3 = 500 -> expected = 1500
    expect(result.avgVariableMonthly).toBe(500);
    expect(result.expectedMonthlyTotal).toBe(1500);
    // Active 2-month variable pace = (600 + 900) / 2 = 750 -> activeOnlyMonthlyTotal = 1750
    expect(result.activeOnlyMonthlyTotal).toBe(1750);
    // Low/high variable across the 3 baseline months: min=0, max=900
    expect(result.lowMonthlyTotal).toBe(1000);
    expect(result.highMonthlyTotal).toBe(1900);

    // When all 3 baseline months are empty, activeOnlyMonthlyTotal is null
    const noOneOffs = forecastExpenses([expenses[0]], { asOf });
    expect(noOneOffs.activeMonthsCount).toBe(0);
    expect(noOneOffs.emptyBaselineMonths).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(noOneOffs.activeOnlyMonthlyTotal).toBeNull();
  });

  it('filters by owner (normalizing missing owner to me) and clamps lookback/horizon bounds', () => {
    const asOf = new Date(2026, 11, 20);
    const expenses: Expense[] = [
      makeExpense({
        id: 'my-rent',
        name: 'Rent',
        amount: 1000,
        category: ExpenseCategory.HOUSING,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: '2026-01-01',
        // owner omitted -> normalized to 'me'
      }),
      makeExpense({
        id: 'partner-gym',
        name: 'Gym',
        amount: 60,
        category: ExpenseCategory.OTHER,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: '2026-01-05',
        owner: 'partner',
      }),
      makeExpense({
        id: 'my-food',
        name: 'Groceries',
        amount: 300,
        category: ExpenseCategory.FOOD,
        date: '2026-10-15',
        owner: 'me',
      }),
      makeExpense({
        id: 'partner-food',
        name: 'Partner Groceries',
        amount: 180,
        category: ExpenseCategory.FOOD,
        date: '2026-11-15',
        owner: 'partner',
      }),
    ];

    const meForecast = forecastExpenses(expenses, { asOf, owner: 'me' });
    expect(meForecast.recurringMonthlyBaseline).toBe(1000);
    expect(meForecast.avgVariableMonthly).toBe(100);
    expect(meForecast.expectedMonthlyTotal).toBe(1100);

    const partnerForecast = forecastExpenses(expenses, { asOf, owner: 'partner' });
    expect(partnerForecast.recurringMonthlyBaseline).toBe(60);
    expect(partnerForecast.avgVariableMonthly).toBe(60);
    expect(partnerForecast.expectedMonthlyTotal).toBe(120);

    const clampedLow = forecastExpenses(expenses, { asOf, lookbackMonths: 0, monthsAhead: -3 });
    expect(clampedLow.lookbackMonths).toBe(1);
    expect(clampedLow.monthsAhead).toBe(1);
    expect(clampedLow.baselineMonths).toHaveLength(1);
    expect(clampedLow.forecastMonths).toHaveLength(1);

    const clampedHigh = forecastExpenses(expenses, { asOf, lookbackMonths: 99, monthsAhead: 24 });
    expect(clampedHigh.lookbackMonths).toBe(12);
    expect(clampedHigh.monthsAhead).toBe(12);
    expect(clampedHigh.baselineMonths).toHaveLength(12);
    expect(clampedHigh.forecastMonths).toHaveLength(12);
  });
});
