import React, { useMemo, useState } from 'react';
import { ActiveTab, Expense, IncomeState, Loan, NetWorthState, PortfolioAsset, SavingsHistoryRecord, Stock } from '../types';
import { Camera, Check, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { FormError } from './ui';
import { deleteHistoryRecord, getSavingsHistory, recordSavingsHistory } from '../services/supabaseService';
import {
  assetBreakdown,
  monthlyIncomingTotal,
  monthlySavingsFromUnspent,
  num,
  totalAssets as sumAssets,
  totalLoanBalance,
} from '../utils/finance';
import { monthSpend } from '../utils/expenseSummary';
import { useToday } from './useToday';

export interface NetWorthProps {
  netWorthData: NetWorthState;
  setNetWorthData: React.Dispatch<React.SetStateAction<NetWorthState>>;
  stocks: Stock[];
  portfolio: PortfolioAsset[];
  userKey?: string;
  history: SavingsHistoryRecord[];
  setHistory: React.Dispatch<React.SetStateAction<SavingsHistoryRecord[]>>;
  onSync?: (overrides?: Record<string, unknown>) => Promise<void>;
  loans?: Loan[];
  income?: IncomeState;
  expenses?: Expense[];
  onNavigate?: (tab: ActiveTab) => void;
}

interface AssetSlice {
  key: 'cash' | 'mutualFunds' | 'stocks' | 'gold' | 'other';
  name: string;
  sub: string;
  value: number;
  color: string;
}

const fmtEur = (n: number): string => {
  const v = num(n);
  return (v < 0 ? '−€' : '€') + Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
};

const monthShortYear = (dateInput: string | Date): string => {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '';
  const month = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
  const year = String(d.getFullYear()).slice(-2);
  return `${month} ${year}`;
};

const buildChartPaths = (
  values: readonly number[],
  width: number,
  height: number,
): { line: string; area: string } => {
  if (values.length === 0) return { line: '', area: '' };
  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const minV = Math.min(...pts);
  const maxV = Math.max(...pts);
  const pad = Math.max(400, (maxV - minV) * 0.12);
  const lo = minV - pad;
  const hi = maxV + pad;
  const rng = hi - lo || 1;
  const n = pts.length;

  const coords = pts.map((v, i) => [
    (i / (n - 1)) * width,
    height - 4 - ((v - lo) / rng) * (height - 12),
  ] as const);

  const line = coords
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
    .join(' ');
  return { line, area: `${line} L${width} ${height} L0 ${height} Z` };
};

export const NetWorth: React.FC<NetWorthProps> = ({
  netWorthData,
  setNetWorthData,
  stocks,
  portfolio,
  userKey,
  history,
  setHistory,
  onSync,
  loans = [],
  income,
  expenses = [],
  onNavigate,
}) => {
  const today = useToday();
  const [editing, setEditing] = useState(false);
  const [cashDraft, setCashDraft] = useState('');
  const [goldDraft, setGoldDraft] = useState('');
  const [otherDraft, setOtherDraft] = useState('');
  const [loanDraft, setLoanDraft] = useState('');

  const [isRecording, setIsRecording] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const breakdown = useMemo(
    () => assetBreakdown(netWorthData, stocks, portfolio),
    [netWorthData, stocks, portfolio],
  );

  const totalAssetsValue = sumAssets(breakdown);
  const totalLiabilities = loans.length > 0 ? totalLoanBalance(loans) : num(netWorthData.remainingLoan);
  const netWorth = totalAssetsValue - totalLiabilities;

  const monthIncoming = useMemo(
    () => (income ? monthlyIncomingTotal(income, today) : 0),
    [income, today],
  );
  const monthSpent = useMemo(() => monthSpend(expenses, today), [expenses, today]);
  const monthlySavings = useMemo(
    () => monthlySavingsFromUnspent(monthIncoming, monthSpent),
    [monthIncoming, monthSpent],
  );
  const currentMonthName = today.toLocaleDateString('en-US', { month: 'long' });

  const sortedHistory = useMemo(
    () => [...history].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()),
    [history],
  );

  const hasTrend = sortedHistory.length >= 2;
  const trendDelta = hasTrend ? netWorth - num(sortedHistory[0].net_worth) : 0;
  const firstSnapshotLabel = hasTrend ? monthShortYear(sortedHistory[0].created_at) : '';

  const chartSeries = useMemo(() => {
    if (sortedHistory.length === 0) {
      const nowLabel = monthShortYear(new Date());
      return {
        values: [netWorth, netWorth],
        labels: [nowLabel, '', 'NOW'] as [string, string, string],
      };
    }
    const points = [
      ...sortedHistory.map(h => ({
        value: num(h.net_worth),
        label: monthShortYear(h.created_at),
      })),
      { value: netWorth, label: 'NOW' },
    ];
    const mid = points[Math.floor((points.length - 1) / 2)];
    return {
      values: points.map(p => p.value),
      labels: [points[0].label, points.length >= 3 ? mid.label : '', points[points.length - 1].label] as [
        string,
        string,
        string,
      ],
    };
  }, [sortedHistory, netWorth]);

  const chartPaths = useMemo(
    () => buildChartPaths(chartSeries.values, 350, 140),
    [chartSeries.values],
  );

  const slices = useMemo<AssetSlice[]>(() => {
    const all: AssetSlice[] = [
      {
        key: 'cash',
        name: 'Cash & savings',
        sub: 'Liquid savings',
        value: breakdown.cash,
        color: '#0B0B0C',
      },
      {
        key: 'mutualFunds',
        name: 'ETF portfolio',
        sub: `${portfolio.length} fund${portfolio.length !== 1 ? 's' : ''}`,
        value: breakdown.mutualFunds,
        color: '#6E56CF',
      },
      {
        key: 'stocks',
        name: 'Stocks',
        sub: `${stocks.length} position${stocks.length !== 1 ? 's' : ''}`,
        value: breakdown.stocks,
        color: '#2F9E6E',
      },
      {
        key: 'gold',
        name: 'Gold',
        sub: 'Physical gold',
        value: breakdown.gold,
        color: '#E07B39',
      },
      {
        key: 'other',
        name: 'Other',
        sub: 'Real estate, crypto, etc.',
        value: breakdown.other,
        color: '#B4B4B0',
      },
    ];
    return all.filter(s => s.value > 0);
  }, [breakdown, portfolio.length, stocks.length]);

  const openEditor = () => {
    setCashDraft(String(num(netWorthData.accumulatedSavings)));
    setGoldDraft(String(num(netWorthData.goldInvestment)));
    setOtherDraft(String(num(netWorthData.otherAssets)));
    setLoanDraft(String(num(netWorthData.remainingLoan)));
    setEditing(true);
  };

  const handleSaveBalances = async (e: React.FormEvent) => {
    e.preventDefault();
    const parseOrZero = (raw: string): number => {
      const v = parseFloat(raw);
      return Number.isFinite(v) && v >= 0 ? v : 0;
    };
    const nextState: NetWorthState = {
      ...netWorthData,
      accumulatedSavings: parseOrZero(cashDraft),
      goldInvestment: parseOrZero(goldDraft),
      otherAssets: parseOrZero(otherDraft),
      remainingLoan: loans.length === 0 ? parseOrZero(loanDraft) : num(netWorthData.remainingLoan),
    };
    setNetWorthData(nextState);
    setEditing(false);
    if (onSync) {
      await onSync({ netWorthData: nextState });
    }
  };

  const handleRecordSnapshot = async () => {
    if (!userKey) {
      setHistoryError('Sign in to record snapshots — they are stored in the cloud.');
      return;
    }
    setHistoryError(null);
    setIsRecording(true);
    try {
      await recordSavingsHistory(userKey, {
        total_assets: totalAssetsValue,
        total_liabilities: totalLiabilities,
        net_worth: netWorth,
        savings_amount: breakdown.cash,
        investment_amount: breakdown.mutualFunds,
        gold_amount: breakdown.gold,
        stock_amount: breakdown.stocks,
      });
      const updatedHistory = await getSavingsHistory(userKey);
      setHistory(updatedHistory);
      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'unknown error';
      setHistoryError(`Could not save the snapshot: ${msg}`);
    } finally {
      setIsRecording(false);
    }
  };

  const handleDeleteRecord = async (id: string) => {
    if (!confirm('Delete this historical record?')) return;
    try {
      setHistoryError(null);
      await deleteHistoryRecord(id);
      setHistory(history.filter(h => h.id !== id));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'unknown error';
      setHistoryError(`Could not delete that snapshot: ${msg}`);
    }
  };

  return (
    <section data-screen-label="Net Worth" className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <span className="text-[13px] text-[#71717A]">Net worth</span>
        <div
          data-testid="net-worth-hero"
          className="text-[48px] font-medium tracking-[-0.045em] leading-none tabular-nums text-[#0B0B0C]"
        >
          {fmtEur(netWorth)}
        </div>
        {hasTrend ? (
          <span
            className={`text-[13px] tabular-nums ${
              trendDelta >= 0 ? 'text-[#1F8A4C]' : 'text-[#DC2626]'
            }`}
          >
            {trendDelta >= 0 ? `+${fmtEur(trendDelta)}` : fmtEur(trendDelta)} since {firstSnapshotLabel}
          </span>
        ) : (
          <span className="text-[13px] text-[#71717A]">Save snapshots to track growth</span>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <svg
          viewBox="0 0 350 140"
          width="100%"
          height="140"
          preserveAspectRatio="none"
          role="img"
          aria-label="Net worth history chart"
          className="block overflow-visible"
        >
          <line x1="0" y1="139.5" x2="350" y2="139.5" stroke="#EAEAE7" />
          <path d={chartPaths.area} fill="#0B0B0C" fillOpacity="0.05" />
          <path
            d={chartPaths.line}
            fill="none"
            stroke="#0B0B0C"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="flex justify-between font-mono text-[10px] text-[#A1A1AA]">
          <span>{chartSeries.labels[0]}</span>
          <span>{chartSeries.labels[1]}</span>
          <span>{chartSeries.labels[2]}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div
          data-testid="net-worth-assets-card"
          className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex flex-col gap-1.5"
        >
          <span className="text-[12px] text-[#71717A]">Assets</span>
          <span className="text-[20px] font-medium tracking-[-0.02em] tabular-nums text-[#0B0B0C]">
            {fmtEur(totalAssetsValue)}
          </span>
        </div>
        <div
          data-testid="net-worth-liabilities-card"
          className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex flex-col gap-1.5"
        >
          <span className="text-[12px] text-[#71717A]">Liabilities</span>
          <span className="text-[20px] font-medium tracking-[-0.02em] tabular-nums text-[#0B0B0C]">
            {fmtEur(totalLiabilities)}
          </span>
        </div>
      </div>

      {income && monthIncoming > 0 && (
        <div
          data-testid="net-worth-monthly-savings"
          className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex items-center justify-between gap-3"
        >
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="text-[14px] font-medium text-[#0B0B0C]">
              Auto-saved this month
            </span>
            <span className="text-[12px] text-[#71717A] truncate">
              Unspent from {currentMonthName} incoming cash
            </span>
          </div>
          <div className="flex flex-col items-end gap-0.5 flex-none">
            <span
              className={`text-[18px] font-medium tracking-[-0.02em] tabular-nums ${
                monthlySavings.over > 0 ? 'text-[#DC2626]' : 'text-[#1F8A4C]'
              }`}
            >
              {monthlySavings.over > 0
                ? `Over by ${fmtEur(monthlySavings.over)}`
                : fmtEur(monthlySavings.saved)}
            </span>
            {monthlySavings.saved > 0 && monthlySavings.savingsRatePct !== null && (
              <span className="text-[11px] font-medium tabular-nums text-[#1F8A4C]">
                {monthlySavings.savingsRatePct}% saved
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C] whitespace-nowrap">
            Assets
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => (editing ? setEditing(false) : openEditor())}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E4E4E0] bg-white px-3 py-1.5 text-xs font-medium text-[#0B0B0C] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
            >
              {editing ? <X size={13} /> : <SlidersHorizontal size={13} />}
              {editing ? 'Close' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={handleRecordSnapshot}
              disabled={isRecording}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E4E4E0] bg-white px-3 py-1.5 text-xs font-medium text-[#0B0B0C] hover:bg-[#F5F5F3] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {showSuccess ? <Check size={13} /> : <Camera size={13} />}
              {showSuccess ? 'Saved' : isRecording ? 'Saving…' : 'Snapshot'}
            </button>
          </div>
        </div>

        <FormError>{historyError}</FormError>

        {editing && (
          <form
            onSubmit={handleSaveBalances}
            noValidate
            className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex flex-col gap-3"
          >
            <div className="flex flex-col divide-y divide-[#F0F0ED]">
              <label htmlFor="nw-cash" className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
                <span className="text-[14px] text-[#0B0B0C]">Cash & savings</span>
                <input
                  id="nw-cash"
                  type="number"
                  min="0"
                  step="any"
                  value={cashDraft}
                  onChange={e => setCashDraft(e.target.value)}
                  className="w-[120px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
                />
              </label>
              <label htmlFor="nw-gold" className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-[14px] text-[#0B0B0C]">Gold</span>
                <input
                  id="nw-gold"
                  type="number"
                  min="0"
                  step="any"
                  value={goldDraft}
                  onChange={e => setGoldDraft(e.target.value)}
                  className="w-[120px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
                />
              </label>
              <label htmlFor="nw-other" className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-[14px] text-[#0B0B0C]">Other assets</span>
                <input
                  id="nw-other"
                  type="number"
                  min="0"
                  step="any"
                  value={otherDraft}
                  onChange={e => setOtherDraft(e.target.value)}
                  className="w-[120px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
                />
              </label>
              {loans.length === 0 && (
                <label htmlFor="nw-loan" className="flex items-center justify-between gap-3 py-2.5 last:pb-0">
                  <span className="text-[14px] text-[#0B0B0C]">Remaining loan</span>
                  <input
                    id="nw-loan"
                    type="number"
                    min="0"
                    step="any"
                    value={loanDraft}
                    onChange={e => setLoanDraft(e.target.value)}
                    className="w-[120px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
                  />
                </label>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              {onNavigate ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('portfolio')}
                    className="rounded-full border border-[#E4E4E0] bg-[#FAFAF9] px-3 py-1 text-xs font-medium text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
                  >
                    Portfolio
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('stocks')}
                    className="rounded-full border border-[#E4E4E0] bg-[#FAFAF9] px-3 py-1 text-xs font-medium text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
                  >
                    Stocks
                  </button>
                </div>
              ) : (
                <span />
              )}
              <button
                type="submit"
                className="h-9 rounded-[10px] border-0 bg-[#0B0B0C] px-4 text-[13px] font-medium text-[#FAFAF9] hover:bg-[#27272A] transition-colors cursor-pointer"
              >
                Save
              </button>
            </div>
          </form>
        )}

        <div className="flex h-[6px] rounded-[3px] overflow-hidden gap-[2px] bg-[#F0F0ED]">
          {slices.map(s => (
            <div
              key={s.key}
              style={{ flex: s.value, backgroundColor: s.color }}
              title={`${s.name}: ${fmtEur(s.value)}`}
            />
          ))}
        </div>

        {slices.length > 0 ? (
          <div className="flex flex-col border-t border-[#EAEAE7]">
            {slices.map(row => {
              const pct = totalAssetsValue > 0 ? Math.round((row.value / totalAssetsValue) * 100) : 0;
              return (
                <div
                  key={row.key}
                  className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-3 py-3 border-b border-[#EAEAE7]"
                >
                  <span
                    className="w-2 h-2 rounded-[2px] flex-none"
                    style={{ backgroundColor: row.color }}
                  />
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[14px] text-[#0B0B0C] truncate">{row.name}</span>
                    <span className="text-[12px] text-[#A1A1AA] truncate">{row.sub}</span>
                  </div>
                  <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">{pct}%</span>
                  <span className="text-[14px] tabular-nums min-w-[72px] text-right text-[#0B0B0C]">
                    {fmtEur(row.value)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="m-0 py-4 text-[13px] text-[#71717A] border-t border-b border-[#EAEAE7]">
            No assets recorded yet. Tap Edit to add your balances.
          </p>
        )}
      </div>

      {sortedHistory.length > 0 && (
        <div className="flex flex-col gap-3">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
            Snapshots
          </h2>
          <div className="flex flex-col border-t border-[#EAEAE7]">
            {[...sortedHistory].reverse().slice(0, 6).map(h => (
              <div
                key={h.id}
                className="flex items-center justify-between gap-3 py-2.5 border-b border-[#EAEAE7]"
              >
                <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
                  {new Date(h.created_at).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[14px] tabular-nums text-[#0B0B0C]">
                    {fmtEur(h.net_worth)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteRecord(h.id)}
                    aria-label="Delete snapshot"
                    className="p-1.5 rounded-full text-[#A1A1AA] hover:text-[#DC2626] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
