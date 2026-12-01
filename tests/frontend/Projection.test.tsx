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

  it('persists cash and monthly income changes via setters and onSync on blur', () => {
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

    const cashInput = screen.getByLabelText(/cash today/i);
    fireEvent.change(cashInput, { target: { value: '15000' } });
    fireEvent.blur(cashInput);

    expect(setNetWorthData).toHaveBeenCalled();
    expect(onSync).toHaveBeenCalledWith({
      netWorthData: expect.objectContaining({ accumulatedSavings: 15000 }),
    });

    const incomeInput = screen.getByLabelText(/monthly income/i);
    fireEvent.change(incomeInput, { target: { value: '6000' } });
    fireEvent.blur(incomeInput);

    expect(setIncome).toHaveBeenCalledWith({ salaryMe: 5000, salaryPartner: 1000 });
    expect(onSync).toHaveBeenCalledWith({
      income: { salaryMe: 5000, salaryPartner: 1000 },
    });
  });
});
