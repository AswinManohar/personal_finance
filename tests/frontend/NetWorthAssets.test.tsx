import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NetWorth } from '../../components/NetWorth';
import { NetWorthState, PortfolioAsset, SavingsHistoryRecord, Stock } from '../../types';

const base: NetWorthState = {
  goldInvestment: 0,
  otherAssets: 0,
  remainingLoan: 0,
  monthlyRecurringSavings: 0,
  accumulatedSavings: 0,
};

const renderNetWorth = (
  over: Partial<NetWorthState> = {},
  stocks: Stock[] = [],
  portfolio: PortfolioAsset[] = [],
  history: SavingsHistoryRecord[] = [],
  extra: Partial<React.ComponentProps<typeof NetWorth>> = {},
) =>
  render(
    <NetWorth
      netWorthData={{ ...base, ...over }}
      setNetWorthData={() => {}}
      stocks={stocks}
      portfolio={portfolio}
      history={history}
      setHistory={() => {}}
      loans={[]}
      {...extra}
    />,
  );

describe('Net worth asset side', () => {
  it('takes cash from accumulatedSavings', () => {
    renderNetWorth({ accumulatedSavings: 12000 });
    expect(document.body.textContent).toContain('12,000');
  });

  it('sums every tracked asset line', () => {
    renderNetWorth(
      { accumulatedSavings: 12000, goldInvestment: 5000, otherAssets: 2000 },
      [{ id: 's', symbol: 'X', quantity: 10, buyPrice: 100, currentPrice: 830, frequency: 'One-time' }],
    );
    // 12,000 + 5,000 + 2,000 + 8,300
    expect(document.body.textContent).toContain('27,300');
    expect(screen.getByText('1 position')).toBeTruthy();
  });

  it('renders no NaN when the cloud hands back a partial netWorthData', () => {
    render(
      <NetWorth
        netWorthData={{ accumulatedSavings: 500 } as NetWorthState}
        setNetWorthData={() => {}}
        stocks={[]}
        portfolio={[]}
        history={[]}
        setHistory={() => {}}
        loans={[]}
      />,
    );
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('shows growth trend when 2+ snapshots exist and prompt when fewer', () => {
    const { unmount } = renderNetWorth({ accumulatedSavings: 10000 });
    expect(screen.getByText('Save snapshots to track growth')).toBeTruthy();
    unmount();

    const history: SavingsHistoryRecord[] = [
      {
        id: 'h1',
        created_at: '2025-08-01T00:00:00Z',
        total_assets: 20000,
        total_liabilities: 0,
        net_worth: 20000,
        savings_amount: 20000,
        investment_amount: 0,
        gold_amount: 0,
        stock_amount: 0,
      },
      {
        id: 'h2',
        created_at: '2026-01-01T00:00:00Z',
        total_assets: 24000,
        total_liabilities: 0,
        net_worth: 24000,
        savings_amount: 24000,
        investment_amount: 0,
        gold_amount: 0,
        stock_amount: 0,
      },
    ];
    renderNetWorth({ accumulatedSavings: 26500 }, [], [], history);
    expect(document.body.textContent).toContain('+€6,500');
  });

  it('saves updated balances via Edit form and syncs', () => {
    const setNetWorthData = vi.fn();
    const onSync = vi.fn().mockResolvedValue(undefined);
    renderNetWorth(
      { accumulatedSavings: 8000, goldInvestment: 1000, otherAssets: 500 },
      [],
      [],
      [],
      { setNetWorthData, onSync },
    );

    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    fireEvent.change(screen.getByLabelText(/cash & savings/i), { target: { value: '15000' } });
    fireEvent.change(screen.getByLabelText(/gold/i), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(setNetWorthData).toHaveBeenCalledWith(
      expect.objectContaining({
        accumulatedSavings: 15000,
        goldInvestment: 2500,
        otherAssets: 500,
      }),
    );
    expect(onSync).toHaveBeenCalledWith({
      netWorthData: expect.objectContaining({
        accumulatedSavings: 15000,
        goldInvestment: 2500,
      }),
    });
  });
});
