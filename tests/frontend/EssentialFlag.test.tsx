import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { Expenses } from '../../components/Expenses';
import { Expense, ExpenseCategory } from '../../types';

const baseIncome = { salaryMe: 0, salaryPartner: 0 };

const renderForm = (setExpenses = vi.fn()) => {
  render(
    <Expenses expenses={[]} setExpenses={setExpenses} income={baseIncome} setIncome={() => {}} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Log expense' }));
  return {
    setExpenses,
    dialog: screen.getByRole('dialog', { name: 'Log expense' }),
  };
};

describe('Essential expense flag', () => {
  it('adds an expense with isEssential=true when the Essential switch is on', () => {
    const { setExpenses, dialog } = renderForm();
    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '1500' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'Rent' } });
    const essentialSwitch = within(dialog).getByRole('switch', { name: 'Essential' });
    fireEvent.click(essentialSwitch);
    expect(essentialSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(setExpenses).toHaveBeenCalledTimes(1);
    const added = setExpenses.mock.calls[0][0];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ name: 'Rent', amount: 1500, isEssential: true });
  });

  it('defaults to non-essential', () => {
    const { setExpenses, dialog } = renderForm();
    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '15' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'Netflix' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(setExpenses.mock.calls[0][0][0].isEssential).toBe(false);
  });
});

describe('Essential badge on recurring rows', () => {
  const rows: Expense[] = [
    {
      id: 'b1',
      name: 'Rent',
      amount: 1500,
      category: ExpenseCategory.HOUSING,
      isRecurring: true,
      recurringFrequency: 'monthly',
      date: '2026-09-01',
      isEssential: true,
      isSubscription: false,
    },
    {
      id: 'b2',
      name: 'Lawyer insurance',
      amount: 32.82,
      category: ExpenseCategory.OTHER,
      isRecurring: true,
      recurringFrequency: 'monthly',
      date: '2026-09-01',
      isSubscription: false,
    },
    {
      id: 's1',
      name: 'Internet subscription',
      amount: 49,
      category: ExpenseCategory.UTILITIES,
      isRecurring: true,
      recurringFrequency: 'monthly',
      date: '2026-09-01',
      isEssential: true,
      isSubscription: true,
    },
  ];

  const renderRows = () => {
    render(
      <Expenses expenses={rows} setExpenses={() => {}} income={baseIncome} setIncome={() => {}} />,
    );
    return (name: string) =>
      screen.getAllByTestId('recurring-row').find(r => r.textContent?.includes(name));
  };

  it('marks an essential bill', () => {
    const row = renderRows();
    expect(row('Rent')?.textContent).toContain('Essential');
  });

  it('marks an essential subscription', () => {
    const row = renderRows();
    expect(row('Internet subscription')?.textContent).toContain('Essential');
  });

  it('leaves a non-essential row unbadged', () => {
    const row = renderRows();
    expect(row('Lawyer insurance')).toBeTruthy();
    expect(row('Lawyer insurance')?.textContent).not.toContain('Essential');
  });
});
