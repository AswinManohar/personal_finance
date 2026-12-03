import React, { useMemo, useState } from 'react';
import { Expense, IncomeState, Loan, NetWorthState } from '../types';
import { localYmd } from '../utils/expenseDate';
import { forecastExpenses } from '../utils/expenseForecast';
import { currentBalance, monthlyAmount, num } from '../utils/finance';

export interface ProjectionProps {
  expenses: Expense[];
  income: IncomeState;
  setIncome: React.Dispatch<React.SetStateAction<IncomeState>>;
  netWorthData: NetWorthState;
  setNetWorthData: React.Dispatch<React.SetStateAction<NetWorthState>>;
  loans: Loan[];
  onSync?: (overrides?: Record<string, unknown>) => Promise<void>;
}

export type HorizonYears = 1 | 2 | 3 | 5;

const HORIZONS: readonly HorizonYears[] = [1, 2, 3, 5];

const FORECAST_HORIZONS: readonly (3 | 6 | 12)[] = [3, 6, 12];

const MILESTONES: readonly [number, string][] = [
  [6, '6 months'],
  [12, '1 year'],
  [24, '2 years'],
  [36, '3 years'],
  [60, '5 years'],
];

const fmtEur = (n: number): string => {
  const v = num(n);
  return (v < 0 ? '−€' : '€') + Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
};

const monthsFromNowLabel = (months: number, now: Date = new Date()): string => {
  const d = new Date(now.getFullYear(), now.getMonth() + months, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }).toUpperCase();
};

const buildSvgPath = (
  vals: readonly number[],
  width: number,
  height: number,
  lo: number,
  hi: number,
): { line: string; area: string } => {
  const n = vals.length;
  if (n < 2) return { line: '', area: '' };
  const rng = hi - lo || 1;
  const pts = vals.map((v, i) => [
    (i / (n - 1)) * width,
    height - 4 - ((v - lo) / rng) * (height - 12),
  ] as const);
  const line = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
    .join(' ');
  return { line, area: `${line} L${width} ${height} L0 ${height} Z` };
};

export const computeAutoMonthlySpend = (
  expenses: readonly Expense[],
  now: Date = new Date(),
): number => {
  const hiYmd = localYmd(now);
  const loDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
  const loYmd = localYmd(loDate);

  let recurringMonthly = 0;
  let variable30 = 0;

  for (const e of expenses) {
    if (e.isRecurring) {
      recurringMonthly += monthlyAmount(e);
    } else if (typeof e.date === 'string' && e.date >= loYmd && e.date <= hiYmd) {
      variable30 += num(e.amount);
    }
  }

  return Math.round(recurringMonthly + variable30);
};

export interface CashSimulationParams {
  months: number;
  startingCash: number;
  monthlyIncome: number;
  monthlySpending: number;
  annualRatePercent: number;
  withInterest: boolean;
  loans: readonly Loan[];
}

export const simulateCashProjection = (params: CashSimulationParams): number[] => {
  const r = params.withInterest ? num(params.annualRatePercent) / 1200 : 0;
  let cash = num(params.startingCash);
  const activeLoans = params.loans.map(l => ({
    balance: currentBalance(l),
    payment: num(l.monthlyPayment),
    rate: num(l.interestRate),
  }));

  const out: number[] = [cash];
  for (let m = 1; m <= params.months; m++) {
    let debtPayment = 0;
    for (const loan of activeLoans) {
      if (loan.balance > 0 && loan.payment > 0) {
        const accrued = loan.balance * (1 + loan.rate / 1200);
        const pay = Math.min(loan.payment, accrued);
        loan.balance = Math.max(0, accrued - pay);
        debtPayment += pay;
      }
    }
    const interest = cash > 0 ? cash * r : 0;
    cash = cash + interest + num(params.monthlyIncome) - num(params.monthlySpending) - debtPayment;
    out.push(cash);
  }
  return out;
};

export const Projection: React.FC<ProjectionProps> = ({
  expenses,
  income,
  setIncome,
  netWorthData,
  setNetWorthData,
  loans,
  onSync,
}) => {
  const [horizon, setHorizon] = useState<HorizonYears>(2);
  const [forecastMonths, setForecastMonths] = useState<3 | 6 | 12>(3);
  const [rate, setRate] = useState<number>(2.5);
  const [cashDraft, setCashDraft] = useState<string | null>(null);
  const [salaryMeDraft, setSalaryMeDraft] = useState<string | null>(null);
  const [salaryPartnerDraft, setSalaryPartnerDraft] = useState<string | null>(null);
  const [spendDraft, setSpendDraft] = useState<string | null>(null);

  const autoSpend = useMemo(() => computeAutoMonthlySpend(expenses), [expenses]);
  const expenseForecast = useMemo(
    () => forecastExpenses(expenses, { lookbackMonths: 3, monthsAhead: forecastMonths }),
    [expenses, forecastMonths],
  );
  const propCash = num(netWorthData.accumulatedSavings);
  const propSalaryMe = num(income.salaryMe);
  const propSalaryPartner = num(income.salaryPartner);

  const cashToday = cashDraft === null
    ? propCash
    : cashDraft.trim() === ''
      ? 0
      : Math.max(0, num(parseFloat(cashDraft)));

  const salaryMeVal = salaryMeDraft === null
    ? propSalaryMe
    : salaryMeDraft.trim() === ''
      ? 0
      : Math.max(0, num(parseFloat(salaryMeDraft)));

  const salaryPartnerVal = salaryPartnerDraft === null
    ? propSalaryPartner
    : salaryPartnerDraft.trim() === ''
      ? 0
      : Math.max(0, num(parseFloat(salaryPartnerDraft)));

  const monthlyIncome = salaryMeVal + salaryPartnerVal;

  const hasCustomSpend = spendDraft !== null && spendDraft.trim() !== '';
  const monthlySpending = hasCustomSpend
    ? Math.max(0, num(parseFloat(spendDraft)))
    : autoSpend;

  const debtPayToday = useMemo(
    () => loans.filter(l => currentBalance(l) > 0).reduce((s, l) => s + num(l.monthlyPayment), 0),
    [loans],
  );

  const simWithInterest = useMemo(
    () =>
      simulateCashProjection({
        months: 60,
        startingCash: cashToday,
        monthlyIncome,
        monthlySpending,
        annualRatePercent: rate,
        withInterest: true,
        loans,
      }),
    [cashToday, monthlyIncome, monthlySpending, rate, loans],
  );

  const simCashOnly = useMemo(
    () =>
      simulateCashProjection({
        months: 60,
        startingCash: cashToday,
        monthlyIncome,
        monthlySpending,
        annualRatePercent: 0,
        withInterest: false,
        loans,
      }),
    [cashToday, monthlyIncome, monthlySpending, loans],
  );

  const horizonMonths = horizon * 12;
  const horizonLabel = horizon === 1 ? '1 year' : `${horizon} years`;
  const projectedEnd = simWithInterest[horizonMonths] ?? cashToday;
  const projectedGain = projectedEnd - cashToday;
  const monthlySaveToday = monthlyIncome - monthlySpending - debtPayToday;

  const { withInterestPath, cashOnlyPath } = useMemo(() => {
    const shown = simWithInterest.slice(0, horizonMonths + 1);
    const shownBase = simCashOnly.slice(0, horizonMonths + 1);
    const lo = Math.min(0, ...shown, ...shownBase);
    const rawHi = Math.max(...shown, ...shownBase);
    const hi = rawHi === lo ? lo + 100 : rawHi;
    return {
      withInterestPath: buildSvgPath(shown, 350, 160, lo, hi),
      cashOnlyPath: buildSvgPath(shownBase, 350, 160, lo, hi),
    };
  }, [simWithInterest, simCashOnly, horizonMonths]);

  const midLabel = useMemo(() => monthsFromNowLabel(horizonMonths / 2), [horizonMonths]);
  const endLabel = useMemo(() => monthsFromNowLabel(horizonMonths), [horizonMonths]);

  const handleCashChange = (raw: string) => {
    setCashDraft(raw);
    const parsed = raw.trim() === '' ? 0 : parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setNetWorthData(prev => ({ ...prev, accumulatedSavings: parsed }));
  };

  const handleCashBlur = () => {
    if (cashDraft === null) return;
    const parsed = cashDraft.trim() === '' ? 0 : parseFloat(cashDraft);
    const nextVal = Number.isFinite(parsed) && parsed >= 0 ? parsed : propCash;
    setCashDraft(null);
    const nextState: NetWorthState = { ...netWorthData, accumulatedSavings: nextVal };
    setNetWorthData(nextState);
    if (onSync) void onSync({ netWorthData: nextState });
  };

  const handleSalaryChange = (which: 'salaryMe' | 'salaryPartner', raw: string) => {
    if (which === 'salaryMe') setSalaryMeDraft(raw);
    else setSalaryPartnerDraft(raw);
    const parsed = raw.trim() === '' ? 0 : parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setIncome(prev => ({ ...prev, [which]: parsed }));
  };

  const handleSalaryBlur = (which: 'salaryMe' | 'salaryPartner') => {
    const draft = which === 'salaryMe' ? salaryMeDraft : salaryPartnerDraft;
    if (draft === null) return;
    const fallback = which === 'salaryMe' ? propSalaryMe : propSalaryPartner;
    const parsed = draft.trim() === '' ? 0 : parseFloat(draft);
    const nextVal = Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
    if (which === 'salaryMe') setSalaryMeDraft(null);
    else setSalaryPartnerDraft(null);
    const nextIncome: IncomeState = {
      salaryMe: which === 'salaryMe' ? nextVal : propSalaryMe,
      salaryPartner: which === 'salaryPartner' ? nextVal : propSalaryPartner,
    };
    setIncome(nextIncome);
    if (onSync) void onSync({ income: nextIncome });
  };

  const handleSpendChange = (raw: string) => {
    setSpendDraft(raw);
  };

  const handleSpendBlur = () => {
    if (spendDraft !== null && spendDraft.trim() === '') {
      setSpendDraft(null);
    }
  };

  const baselineRangeLabel =
    expenseForecast.baselineMonths.length > 0
      ? `${expenseForecast.baselineMonths[0].label} – ${expenseForecast.baselineMonths[expenseForecast.baselineMonths.length - 1].label}`
      : '';
  const roundedForecastMonthly = Math.round(expenseForecast.expectedMonthlyTotal);
  const isForecastApplied = hasCustomSpend && roundedForecastMonthly === monthlySpending;
  const emptyBaselineLabels = expenseForecast.baselineMonths
    .filter(m => m.oneOffCount === 0)
    .map(m => m.label);
  const emptyLabels =
    emptyBaselineLabels.length <= 1
      ? emptyBaselineLabels.join('')
      : `${emptyBaselineLabels.slice(0, -1).join(', ')} and ${emptyBaselineLabels[emptyBaselineLabels.length - 1]}`;
  const maxScheduleTotal = Math.max(
    1,
    ...expenseForecast.baselineMonths.map(m => m.total),
    ...expenseForecast.forecastMonths.map(m => m.expectedTotal),
  );
  const topForecastCategories = expenseForecast.byCategory.slice(0, 6);

  return (
    <section data-screen-label="Projection" className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <span className="text-[13px] text-[#71717A]">Projected cash in {horizonLabel}</span>
        <div
          data-testid="projection-hero"
          className="text-[48px] font-medium tracking-[-0.045em] leading-none tabular-nums text-[#0B0B0C]"
        >
          {fmtEur(projectedEnd)}
        </div>
        <span
          className={`text-[13px] tabular-nums ${
            projectedGain >= 0 ? 'text-[#1F8A4C]' : 'text-[#DC2626]'
          }`}
        >
          {projectedGain >= 0 ? `+${fmtEur(projectedGain)}` : fmtEur(projectedGain)} from today
        </span>

        <div
          role="group"
          aria-label="Projection horizon"
          className="inline-flex gap-0.5 bg-[#F0F0ED] rounded-[10px] p-[3px] self-start"
        >
          {HORIZONS.map(y => {
            const active = horizon === y;
            return (
              <button
                key={y}
                type="button"
                aria-pressed={active}
                onClick={() => setHorizon(y)}
                className={`border-0 rounded-[7px] px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  active
                    ? 'bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                    : 'bg-transparent text-[#71717A]'
                }`}
              >
                {y}Y
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <svg
          viewBox="0 0 350 160"
          width="100%"
          height="160"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Projected cash over ${horizonLabel}`}
          className="block overflow-visible"
        >
          <line x1="0" y1="159.5" x2="350" y2="159.5" stroke="#EAEAE7" />
          <path d={withInterestPath.area} fill="#0B0B0C" fillOpacity="0.05" />
          <path
            d={cashOnlyPath.line}
            fill="none"
            stroke="#A1A1AA"
            strokeWidth="1"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={withInterestPath.line}
            fill="none"
            stroke="#0B0B0C"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="flex justify-between font-mono text-[10px] text-[#A1A1AA]">
          <span>NOW</span>
          <span>{midLabel}</span>
          <span>{endLabel}</span>
        </div>
        <div className="flex gap-4 text-xs text-[#71717A] mt-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-[1.5px] bg-[#0B0B0C]" />
            With interest
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0 border-t border-dashed border-[#A1A1AA]" />
            Cash only
          </span>
        </div>
      </div>

      <div className="flex flex-col border-t border-[#EAEAE7]">
        {MILESTONES.map(([months, label]) => {
          const isCurrentHorizon = months === horizonMonths;
          return (
            <div
              key={months}
              data-testid={`milestone-${months}`}
              className={`flex justify-between items-center py-3 border-b border-[#EAEAE7] ${
                isCurrentHorizon ? 'font-medium text-[#0B0B0C]' : 'text-[#71717A]'
              }`}
            >
              <span className="text-[14px]">{label}</span>
              <span className="text-[14px] tabular-nums">{fmtEur(simWithInterest[months] ?? cashToday)}</span>
            </div>
          );
        })}
      </div>

      <div data-testid="expense-forecast-section" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
            Expense forecast
          </h2>

          <div
            role="group"
            aria-label="Expense forecast horizon"
            className="inline-flex gap-0.5 bg-[#F0F0ED] rounded-[10px] p-[3px]"
          >
            {FORECAST_HORIZONS.map(m => {
              const active = forecastMonths === m;
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setForecastMonths(m)}
                  className={`border-0 rounded-[7px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                    active
                      ? 'bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                      : 'bg-transparent text-[#71717A]'
                  }`}
                >
                  {m}M
                </button>
              );
            })}
          </div>
        </div>

        <div className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-[12px] text-[#71717A]">
              Based on past 3 months{baselineRangeLabel ? ` · ${baselineRangeLabel}` : ''}
            </span>
            <div className="flex items-baseline justify-between gap-3 flex-wrap">
              <div
                data-testid="forecast-monthly-hero"
                className="text-[28px] font-medium tracking-[-0.03em] leading-none tabular-nums text-[#0B0B0C]"
              >
                {fmtEur(expenseForecast.expectedMonthlyTotal)}/mo
              </div>
              <button
                type="button"
                onClick={() => setSpendDraft(String(roundedForecastMonthly))}
                className={`border-0 rounded-[8px] px-3 py-1.5 text-[12px] font-medium cursor-pointer transition-colors ${
                  isForecastApplied
                    ? 'bg-[#F0F0ED] text-[#71717A]'
                    : 'bg-[#0B0B0C] text-[#FAFAF9] hover:opacity-90'
                }`}
              >
                {isForecastApplied ? 'Applied to projection' : 'Use in projection'}
              </button>
            </div>
            <span className="text-[13px] text-[#71717A] tabular-nums">
              {fmtEur(expenseForecast.recurringMonthlyBaseline)} recurring · {fmtEur(expenseForecast.avgVariableMonthly)} variable avg
            </span>
            <span className="text-[12px] text-[#71717A] tabular-nums">
              Next {forecastMonths} months: {fmtEur(expenseForecast.horizonTotal)} · Range {fmtEur(expenseForecast.lowMonthlyTotal)}–{fmtEur(expenseForecast.highMonthlyTotal)}/mo
            </span>
          </div>

          {expenseForecast.emptyBaselineMonths.length > 0 &&
            expenseForecast.activeOnlyMonthlyTotal !== null && (
              <p className="m-0 rounded-[10px] bg-[#FAFAF9] border border-[#F0F0ED] px-3 py-2 text-[12px] leading-[1.45] text-[#71717A] tabular-nums">
                {emptyLabels} had no one-off expenses logged. Active {expenseForecast.activeMonthsCount}-month pace is {fmtEur(expenseForecast.activeOnlyMonthlyTotal)}/mo.
              </p>
            )}

          <div className="border-t border-[#F0F0ED] pt-3.5 flex flex-col gap-2">
            <span className="text-[12px] font-medium text-[#71717A]">Monthly schedule</span>
            <div className="flex flex-col gap-1.5">
              {expenseForecast.baselineMonths.map(m => {
                const pct = Math.max(0, Math.min(100, (m.total / maxScheduleTotal) * 100));
                return (
                  <div
                    key={`actual-${m.month}`}
                    data-testid={`forecast-row-actual-${m.month}`}
                    className="grid grid-cols-[54px_52px_1fr_auto] items-center gap-2 text-[13px] text-[#71717A] min-h-[26px]"
                  >
                    <span>{m.label}</span>
                    <span className="text-[11px] text-[#A1A1AA]">Actual</span>
                    <div className="h-1.5 rounded-full bg-[#F0F0ED] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#A1A1AA]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="tabular-nums text-right min-w-[58px]">{fmtEur(m.total)}</span>
                  </div>
                );
              })}

              {expenseForecast.forecastMonths.map(m => {
                const pct = Math.max(0, Math.min(100, (m.expectedTotal / maxScheduleTotal) * 100));
                return (
                  <div
                    key={`forecast-${m.month}`}
                    data-testid={`forecast-row-future-${m.month}`}
                    className="grid grid-cols-[54px_52px_1fr_auto] items-center gap-2 text-[13px] text-[#0B0B0C] min-h-[26px]"
                  >
                    <span className="font-medium">{m.label}</span>
                    <span className="text-[11px] text-[#71717A]">Forecast</span>
                    <div className="h-1.5 rounded-full bg-[#F0F0ED] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#0B0B0C]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="tabular-nums font-medium text-right min-w-[58px]">
                      {fmtEur(m.expectedTotal)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {topForecastCategories.length > 0 && (
            <div className="border-t border-[#F0F0ED] pt-3.5 flex flex-col gap-2.5">
              <span className="text-[12px] font-medium text-[#71717A]">By category</span>
              <div className="flex flex-col gap-2.5">
                {topForecastCategories.map(cat => (
                  <div key={cat.category} className="flex flex-col gap-1">
                    <div className="flex justify-between items-center text-[13px] text-[#0B0B0C]">
                      <span>{cat.category}</span>
                      <span className="tabular-nums">{fmtEur(cat.forecastMonthly)}/mo</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[#F0F0ED] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#0B0B0C]"
                        style={{ width: `${Math.max(0, Math.min(100, cat.sharePct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C] whitespace-nowrap">
          Assumptions
        </h2>

        <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-1">
          <label
            htmlFor="proj-cash"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <span className="text-[14px] text-[#0B0B0C]">Cash today</span>
            <input
              id="proj-cash"
              type="number"
              min="0"
              step="any"
              value={cashDraft ?? String(Math.round(propCash))}
              onChange={e => handleCashChange(e.target.value)}
              onBlur={handleCashBlur}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <label
            htmlFor="proj-salary-me"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <span className="text-[14px] text-[#0B0B0C]">My salary</span>
            <input
              id="proj-salary-me"
              type="number"
              min="0"
              step="any"
              value={salaryMeDraft ?? String(Math.round(propSalaryMe))}
              onChange={e => handleSalaryChange('salaryMe', e.target.value)}
              onBlur={() => handleSalaryBlur('salaryMe')}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <label
            htmlFor="proj-salary-partner"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <span className="text-[14px] text-[#0B0B0C]">Partner&apos;s salary</span>
            <input
              id="proj-salary-partner"
              type="number"
              min="0"
              step="any"
              value={salaryPartnerDraft ?? String(Math.round(propSalaryPartner))}
              onChange={e => handleSalaryChange('salaryPartner', e.target.value)}
              onBlur={() => handleSalaryBlur('salaryPartner')}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <div className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]">
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] text-[#0B0B0C]">Monthly incoming cash</span>
              <span className="text-[12px] text-[#A1A1AA]">Starts each month</span>
            </div>
            <span
              data-testid="proj-incoming-cash"
              className="text-[14px] font-medium tabular-nums text-[#0B0B0C] pr-2.5"
            >
              {fmtEur(monthlyIncome)}
            </span>
          </div>

          <label
            htmlFor="proj-spend"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] text-[#0B0B0C]">Monthly spending</span>
              <span className="text-[12px] text-[#A1A1AA]">
                {hasCustomSpend ? 'Custom' : 'From Expenses'}
              </span>
            </div>
            <input
              id="proj-spend"
              type="number"
              min="0"
              step="any"
              value={spendDraft ?? String(autoSpend)}
              onChange={e => handleSpendChange(e.target.value)}
              onBlur={handleSpendBlur}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <div className="flex justify-between items-center py-3.5 border-b border-[#F0F0ED]">
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] text-[#0B0B0C]">Debt payments</span>
              <span className="text-[12px] text-[#A1A1AA]">Stop as each loan clears</span>
            </div>
            <span className="text-[14px] tabular-nums text-[#0B0B0C] pr-2.5">
              {fmtEur(debtPayToday)}
            </span>
          </div>

          <div className="flex flex-col gap-2.5 py-3.5">
            <div className="flex justify-between">
              <label htmlFor="proj-rate" className="text-[14px] text-[#0B0B0C]">
                Savings interest
              </label>
              <span className="text-[14px] tabular-nums text-[#0B0B0C]">
                {rate.toFixed(2)}% APY
              </span>
            </div>
            <input
              id="proj-rate"
              type="range"
              min="0"
              max="6"
              step="0.25"
              value={rate}
              onChange={e => setRate(parseFloat(e.target.value))}
              className="w-full m-0 accent-[#0B0B0C]"
            />
          </div>
        </div>

        <span className="text-xs text-[#A1A1AA] tabular-nums">
          Saving {fmtEur(monthlySaveToday)}/mo today
        </span>
      </div>
    </section>
  );
};
