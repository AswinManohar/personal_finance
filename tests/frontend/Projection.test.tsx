import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  Projection,
  computeAutoMonthlySpend,
  simulateCashProjection,
} from '../../components/Projection';
import { Expense, ExpenseCategory, IncomeState, Loan, NetWorthState } from '../../types';
import { localYmd } from '../../utils/expenseDate';

const baseNetWorth: NetWorthState = {
  goldInvestment: 0,
  otherAssets: 0,
  remainingLoan: 0,
  monthlyRecurringSavings: 0,
  accumulatedSavings: 10000,
};

const baseIncome: IncomeState = {
  salaryMe: 4000,
  salaryPartner: 1000,
};

const today = new Date();
const daysAgo = (n: number) =>
  localYmd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));

const sampleExpenses: Expense[] = [
  {
    id: 'e1',
    name: 'Rent',
    amount: 1200,
    category: ExpenseCategory.HOUSING,
    isRecurring: true,
    recurringFrequency: 'monthly',
    date: daysAgo(45),
  },
  {
    id: 'e2',
    name: 'Insurance',
    amount: 1200,
    category: ExpenseCategory.OTHER,
    isRecurring: true,
    recurringFrequency: 'yearly',
    date: daysAgo(90),
  },
  {
    id: 'e3',
    name: 'Groceries',
    amount: 700,
    category: ExpenseCategory.FOOD,
    isRecurring: false,
    date: daysAgo(5),
  },
  {
    id: 'e4',
    name: 'Old flight',
    amount: 999,
    category: ExpenseCategory.TRANSPORT,
    isRecurring: false,
    date: daysAgo(45),
  },
];

describe('Projection screen', () => {
  it('computes auto-spend from recurring monthly equivalents plus last-30-day one-offs', () => {
    expect(computeAutoMonthlySpend(sampleExpenses, today)).toBe(2000);

    render(
      <Projection
        expenses={sampleExpenses}
        income={baseIncome}
        setIncome={() => {}}
        netWorthData={baseNetWorth}
        setNetWorthData={() => {}}
        loans={[]}
      />,
    );

    const spendInput = screen.getByLabelText(/monthly spending/i) as HTMLInputElement;
    expect(spendInput.value).toBe('2000');
    expect(screen.getByText('From Expenses')).toBeTruthy();
    expect(screen.getByText('Saving €3,000/mo today')).toBeTruthy();
  });

  it('switches between 1Y, 2Y, 3Y, and 5Y horizons and highlights the matching milestone', () => {
    render(
      <Projection
        expenses={sampleExpenses}
        income={baseIncome}
        setIncome={() => {}}
        netWorthData={baseNetWorth}
        setNetWorthData={() => {}}
        loans={[]}
      />,
    );

    expect(screen.getByText('Projected cash in 2 years')).toBeTruthy();
    const hero2Y = screen.getByTestId('projection-hero').textContent!;
    expect(screen.getByTestId('milestone-24').className).toContain('font-medium');
    expect(screen.getByTestId('milestone-24').textContent).toContain(hero2Y);

    fireEvent.click(screen.getByRole('button', { name: '1Y' }));
    expect(screen.getByText('Projected cash in 1 year')).toBeTruthy();
    const hero1Y = screen.getByTestId('projection-hero').textContent!;
    expect(hero1Y).not.toBe(hero2Y);
    expect(screen.getByTestId('milestone-12').className).toContain('font-medium');

    fireEvent.click(screen.getByRole('button', { name: '3Y' }));
    expect(screen.getByText('Projected cash in 3 years')).toBeTruthy();
    expect(screen.getByTestId('milestone-36').className).toContain('font-medium');

    fireEvent.click(screen.getByRole('button', { name: '5Y' }));
    expect(screen.getByText('Projected cash in 5 years')).toBeTruthy();
    const hero5Y = screen.getByTestId('projection-hero').textContent!;
    expect(screen.getByTestId('milestone-60').className).toContain('font-medium');
    expect(screen.getByTestId('milestone-60').textContent).toContain(hero5Y);
  });

  it('stops deducting debt payments automatically once a loan clears', () => {
    const shortLoan: Loan = {
      id: 'l-short',
      name: 'Short Loan',
      balance: 2000,
      interestRate: 0,
      monthlyPayment: 500,
    };

    const sim = simulateCashProjection({
      months: 12,
      startingCash: 0,
      monthlyIncome: 1000,
      monthlySpending: 0,
      annualRatePercent: 0,
      withInterest: false,
      loans: [shortLoan],
    });

    // Months 1..4 save 500/mo (= 2,000), months 5..12 save 1,000/mo (= +8,000) -> 10,000 total.
    expect(sim[4]).toBe(2000);
    expect(sim[12]).toBe(10000);

    render(
      <Projection
        expenses={[]}
        income={{ salaryMe: 1000, salaryPartner: 0 }}
        setIncome={() => {}}
        netWorthData={{ ...baseNetWorth, accumulatedSavings: 0 }}
        setNetWorthData={() => {}}
        loans={[shortLoan]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/savings interest/i), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '1Y' }));
    expect(screen.getByTestId('projection-hero').textContent).toBe('€10,000');
  });

  it('increases projected cash when the savings interest slider is raised', () => {
    render(
      <Projection
        expenses={sampleExpenses}
        income={baseIncome}
        setIncome={() => {}}
        netWorthData={baseNetWorth}
        setNetWorthData={() => {}}
        loans={[]}
      />,
    );

    const slider = screen.getByLabelText(/savings interest/i);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(screen.getByText('0.00% APY')).toBeTruthy();
    const atZero = parseInt(
      screen.getByTestId('projection-hero').textContent!.replace(/[^0-9-]/g, ''),
      10,
    );

    fireEvent.change(slider, { target: { value: '5' } });
    expect(screen.getByText('5.00% APY')).toBeTruthy();
    const atFive = parseInt(
      screen.getByTestId('projection-hero').textContent!.replace(/[^0-9-]/g, ''),
      10,
    );

    expect(atFive).toBeGreaterThan(atZero);
  });

  it('supports overriding monthly spending locally and reverting when cleared', () => {
    render(
      <Projection
        expenses={sampleExpenses}
        income={baseIncome}
        setIncome={() => {}}
        netWorthData={baseNetWorth}
        setNetWorthData={() => {}}
        loans={[]}
      />,
    );

    const spendInput = screen.getByLabelText(/monthly spending/i) as HTMLInputElement;
    const initialHero = screen.getByTestId('projection-hero').textContent;

    fireEvent.change(spendInput, { target: { value: '3500' } });
    expect(screen.getByText('Custom')).toBeTruthy();
    expect(screen.getByText('Saving €1,500/mo today')).toBeTruthy();
    expect(screen.getByTestId('projection-hero').textContent).not.toBe(initialHero);

    fireEvent.change(spendInput, { target: { value: '' } });
    fireEvent.blur(spendInput);
    expect(screen.getByText('From Expenses')).toBeTruthy();
    expect(spendInput.value).toBe('2000');
    expect(screen.getByTestId('projection-hero').textContent).toBe(initialHero);
  });

  it('persists cash and per-person salary changes via setters and onSync on blur', () => {
    const setNetWorthData = vi.fn();
    const setIncome = vi.fn();
    const onSync = vi.fn().mockResolvedValue(undefined);

    render(
      <Projection
        expenses={sampleExpenses}
        income={baseIncome}
        setIncome={setIncome}
        netWorthData={baseNetWorth}
        setNetWorthData={setNetWorthData}
        loans={[]}
        onSync={onSync}
      />,
    );

    expect(screen.getByTestId('proj-incoming-cash').textContent).toBe('€5,000');

    const cashInput = screen.getByLabelText(/cash today/i);
    fireEvent.change(cashInput, { target: { value: '15000' } });
    fireEvent.blur(cashInput);

    expect(setNetWorthData).toHaveBeenCalled();
    expect(onSync).toHaveBeenCalledWith({
      netWorthData: expect.objectContaining({ accumulatedSavings: 15000 }),
    });

    const mySalaryInput = screen.getByLabelText(/my salary/i);
    fireEvent.change(mySalaryInput, { target: { value: '4500' } });
    fireEvent.blur(mySalaryInput);

    expect(setIncome).toHaveBeenCalledWith({ salaryMe: 4500, salaryPartner: 1000 });
    expect(onSync).toHaveBeenCalledWith({
      income: { salaryMe: 4500, salaryPartner: 1000 },
    });

    const partnerSalaryInput = screen.getByLabelText(/partner's salary/i);
    fireEvent.change(partnerSalaryInput, { target: { value: '2500' } });
    fireEvent.blur(partnerSalaryInput);

    expect(setIncome).toHaveBeenCalledWith({ salaryMe: 4000, salaryPartner: 2500 });
    expect(onSync).toHaveBeenCalledWith({
      income: { salaryMe: 4000, salaryPartner: 2500 },
    });
  });

  describe('Expense forecast section', () => {
    const monthDate = (monthsDelta: number, day = 15): string =>
      localYmd(new Date(today.getFullYear(), today.getMonth() + monthsDelta, day));

    const forecastFixtureExpenses: Expense[] = [
      {
        id: 'f-rent',
        name: 'Rent',
        amount: 1200,
        category: ExpenseCategory.HOUSING,
        isRecurring: true,
        recurringFrequency: 'monthly',
        date: monthDate(-6, 1),
      },
      {
        id: 'f-m3',
        name: 'Three months ago food',
        amount: 300,
        category: ExpenseCategory.FOOD,
        isRecurring: false,
        date: monthDate(-3, 10),
      },
      {
        id: 'f-m2',
        name: 'Two months ago food',
        amount: 600,
        category: ExpenseCategory.FOOD,
        isRecurring: false,
        date: monthDate(-2, 10),
      },
      {
        id: 'f-m1',
        name: 'Last month food',
        amount: 300,
        category: ExpenseCategory.FOOD,
        isRecurring: false,
        date: monthDate(-1, 10),
      },
      // Current-month one-off so autoSpend differs from the 3-month baseline forecast (1600)
      {
        id: 'f-now',
        name: 'Current month spike',
        amount: 1000,
        category: ExpenseCategory.OTHER,
        isRecurring: false,
        date: localYmd(today),
      },
    ];

    it('renders the 3-month expense forecast and switches between 3M, 6M, and 12M horizons', () => {
      render(
        <Projection
          expenses={forecastFixtureExpenses}
          income={baseIncome}
          setIncome={() => {}}
          netWorthData={baseNetWorth}
          setNetWorthData={() => {}}
          loans={[]}
        />,
      );

      const section = screen.getByTestId('expense-forecast-section');
      expect(section).toBeTruthy();
      expect(screen.getByTestId('forecast-monthly-hero').textContent).toBe('€1,600/mo');
      expect(section.textContent).toContain('€1,200 recurring · €400 variable avg');
      expect(section.textContent).toContain('Next 3 months: €4,800 · Range €1,500–€1,800/mo');
      expect(section.textContent).not.toContain('had no one-off expenses logged');

      // 3 baseline actual rows + 3 forecast rows initially
      expect(section.querySelectorAll('[data-testid^="forecast-row-actual-"]')).toHaveLength(3);
      expect(section.querySelectorAll('[data-testid^="forecast-row-future-"]')).toHaveLength(3);

      fireEvent.click(screen.getByRole('button', { name: '6M' }));
      expect(section.textContent).toContain('Next 6 months: €9,600');
      expect(section.querySelectorAll('[data-testid^="forecast-row-future-"]')).toHaveLength(6);

      fireEvent.click(screen.getByRole('button', { name: '12M' }));
      expect(section.textContent).toContain('Next 12 months: €19,200');
      expect(section.querySelectorAll('[data-testid^="forecast-row-future-"]')).toHaveLength(12);
    });

    it('shows the empty baseline month caveat when a baseline month has no one-off expenses', () => {
      const partialExpenses = forecastFixtureExpenses.filter(e => e.id !== 'f-m3');

      render(
        <Projection
          expenses={partialExpenses}
          income={baseIncome}
          setIncome={() => {}}
          netWorthData={baseNetWorth}
          setNetWorthData={() => {}}
          loans={[]}
        />,
      );

      const section = screen.getByTestId('expense-forecast-section');
      // Recurring 1200 + (600 + 300)/3 = 1500; active 2-month pace = 1200 + 450 = 1650
      expect(screen.getByTestId('forecast-monthly-hero').textContent).toBe('€1,500/mo');
      expect(section.textContent).toContain('had no one-off expenses logged.');
      expect(section.textContent).toContain('Active 2-month pace is €1,650/mo.');
    });

    it('applies the forecast monthly total to Monthly spending and recalculates the projection hero', () => {
      render(
        <Projection
          expenses={forecastFixtureExpenses}
          income={baseIncome}
          setIncome={() => {}}
          netWorthData={baseNetWorth}
          setNetWorthData={() => {}}
          loans={[]}
        />,
      );

      const spendInput = screen.getByLabelText(/monthly spending/i) as HTMLInputElement;
      const expectedAuto = computeAutoMonthlySpend(forecastFixtureExpenses, today);
      expect(expectedAuto).not.toBe(1600);
      expect(spendInput.value).toBe(String(expectedAuto));
      const heroBefore = screen.getByTestId('projection-hero').textContent;

      fireEvent.click(screen.getByRole('button', { name: 'Use in projection' }));

      expect(spendInput.value).toBe('1600');
      expect(screen.getByRole('button', { name: 'Applied to projection' })).toBeTruthy();
      expect(screen.getByText('Custom')).toBeTruthy();
      expect(screen.getByText('Saving €3,400/mo today')).toBeTruthy();
      expect(screen.getByTestId('projection-hero').textContent).not.toBe(heroBefore);
    });
  });
});
