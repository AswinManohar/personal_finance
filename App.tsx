import React, { useState, useEffect, useCallback, useMemo, useRef, Component, ErrorInfo, ReactNode } from 'react';
import { ActiveTab, Expense, InvestmentState, SavingsGoal as SavingsGoalType, FIREState, PortfolioAsset, IncomeState, Stock, NetWorthState, SavingsHistoryRecord, EmergencyFundState, Loan } from './types';
import { Expenses } from './components/Expenses';
import { InvestmentCalculator } from './components/InvestmentCalculator';
import { SavingsGoal } from './components/SavingsGoal';
import { NetWorth } from './components/NetWorth';
import { FIRECalculator } from './components/FIRECalculator';
import { Portfolio } from './components/Portfolio';
import { Stocks } from './components/Stocks';
import { DataManagement } from './components/DataManagement';
import { SavingsDashboard } from './components/SavingsDashboard';
import { Debts } from './components/Debts';
import { Login } from './components/Login';
import { StatementReview } from './components/StatementReview';
import { FinanceChat } from './components/FinanceChat';
import { Projection } from './components/Projection';
import { BottomNav } from './components/shell/BottomNav';
import { MoreSheet } from './components/shell/MoreSheet';
import { Toast, useToast } from './components/shell/Toast';
import { isMoreDestination } from './components/shell/navigation';
import { mergePulledExpenses } from './utils/mergeExpenses';
import { assetBreakdown, normaliseContributions, num } from './utils/finance';
import { captureKeyFromUrl } from './services/advanziaCapture';
import { Capacitor } from '@capacitor/core';
import { AlertTriangle, CloudOff, RefreshCw, Settings } from 'lucide-react';
import { pullFromCloud, pushToCloud, isNetworkError, supabase } from './services/supabaseService';
import { signOut, initAuth } from './services/auth';
import { revoke as revokeGmail } from './services/gmailAuth';
import { startNativeShell } from './services/nativeShell';

// Global Error Boundary
class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; error: Error | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Cashflow Critical Crash:', error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FAFAF9] flex flex-col items-center justify-center p-6 text-center">
          <div className="w-16 h-16 bg-[#F0F0ED] text-[#DC2626] rounded-[16px] flex items-center justify-center mb-5">
            <AlertTriangle size={32} aria-hidden="true" />
          </div>
          <h1 className="text-[22px] font-semibold text-[#0B0B0C] mb-2">Application Crash</h1>
          <p className="text-[14px] text-[#71717A] max-w-md mb-6">
            Cashflow encountered a critical error.
          </p>
          <button
            type="button"
            onClick={() => {
              window.localStorage.clear();
              window.location.href = window.location.origin;
            }}
            className="bg-[#0B0B0C] text-[#FAFAF9] px-6 py-3 rounded-[12px] text-[14px] font-medium hover:opacity-90 transition-opacity border-0 cursor-pointer"
          >
            Reset App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// The 9 blob sections a push can carry (matches BLOB_SECTION_KEYS in
// services/supabaseService.ts). `expenses`/`deletedExpenseIds` are handled by
// their own dedicated table and are never gated through this list.
const SYNCED_BLOB_KEYS = [
  'portfolio', 'stocks', 'income', 'investment', 'goal', 'fire',
  'netWorthData', 'emergencyFund', 'loans',
] as const;

// Helper hook for local storage persistence
function usePersistedState<T>(key: string, initialValue: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    try {
      const item = window.localStorage.getItem(key);
      return item !== null ? JSON.parse(item) : initialValue;
    } catch {
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(state));
    } catch { }
  }, [key, state]);

  return [state, setState];
}

const AppMain: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('expenses');
  const [moreOpen, setMoreOpen] = useState(false);
  const { message: toastMessage, toast } = useToast();
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'success' | 'error' | 'offline'>('idle');
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [isGuest, setIsGuest] = useState(() => window.localStorage.getItem('isGuest') === 'true');
  const [userMetadata, setUserMetadata] = useState<any>(null);

  // Persisted State
  const [expenses, setExpenses] = usePersistedState<Expense[]>('expenses', []);
  const [income, setIncome] = usePersistedState<IncomeState>('income', { salaryMe: 0, salaryPartner: 0 });
  const [investment, setInvestment] = usePersistedState<InvestmentState>('investment', {
    initialPrincipal: 5000,
    monthlyContribution: 500,
    annualInterestRate: 7,
    yearsToGrow: 10,
  });
  const [goal, setGoal] = usePersistedState<SavingsGoalType>('goal', {
    targetAmount: 10000,
    targetDate: new Date(new Date().setFullYear(new Date().getFullYear() + 1)).toISOString().split('T')[0],
  });
  const [netWorthData, setNetWorthData] = usePersistedState<NetWorthState>('networth', {
    goldInvestment: 0,
    otherAssets: 0,
    remainingLoan: 0,
    monthlyRecurringSavings: 0,
    accumulatedSavings: 0,
  });
  const [history, setHistory] = usePersistedState<SavingsHistoryRecord[]>('savings_history', []);
  const [fire, setFire] = usePersistedState<FIREState>('fire', {
    currentAge: 30,
    annualExpenses: 30000,
    currentNetWorth: 50000,
    annualSavings: 12000,
    annualReturn: 7,
    withdrawalRate: 4,
  });
  const [emergencyFund, setEmergencyFund] = usePersistedState<EmergencyFundState>('emergency_fund', {
    targetAmount: 0,
    currentAmount: 0,
  });
  const [loans, setLoans] = usePersistedState<Loan[]>('loans', []);
  const [deletedExpenseIds, setDeletedExpenseIds] = usePersistedState<string[]>('deleted_expense_ids', []);
  const [portfolio, setPortfolio] = usePersistedState<PortfolioAsset[]>('portfolio', []);
  const [stocks, setStocks] = usePersistedState<Stock[]>('stocks', []);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const breakdown = useMemo(
    () => assetBreakdown(netWorthData, stocks, portfolio),
    [netWorthData, stocks, portfolio],
  );

  const lastSyncedSectionsRef = useRef<Record<string, string>>({});
  const pullInProgressRef = useRef(false);
  const syncInProgressRef = useRef(false);
  const pushPendingRef = useRef(false);
  const [autoPushQueued, setAutoPushQueued] = useState(0);
  const [firstPull, setFirstPull] = useState<'pending' | 'done' | 'failed'>('pending');

  const activeUserKey = sessionUserId;

  const performCloudPull = useCallback(async () => {
    if (!activeUserKey || pullInProgressRef.current) return;

    pullInProgressRef.current = true;
    setSyncStatus('syncing');

    try {
      const { data, deletedExpenseIds: cloudTombstones, updatedAt } = await pullFromCloud(activeUserKey);

      if (data) {
        if (data.expenses) {
          setExpenses(prev => mergePulledExpenses(prev, data.expenses, cloudTombstones));
        }
        if (data.portfolio) setPortfolio(data.portfolio);
        if (data.stocks) setStocks(data.stocks);
        if (data.income) setIncome(data.income);
        if (data.investment) setInvestment(data.investment);
        if (data.goal) setGoal(data.goal);
        if (data.fire) setFire(data.fire);
        if (data.netWorthData) setNetWorthData(data.netWorthData);
        if (data.history) setHistory(data.history);
        const normalisedEmergencyFund = data.emergencyFund
          ? {
              targetAmount: num(data.emergencyFund.targetAmount),
              currentAmount: num(data.emergencyFund.currentAmount),
              contributions: normaliseContributions(data.emergencyFund.contributions),
            }
          : undefined;
        if (normalisedEmergencyFund) setEmergencyFund(normalisedEmergencyFund);
        if (data.loans) setLoans(data.loans);

        const pulledSections: Record<string, any> = {
          portfolio: data.portfolio,
          stocks: data.stocks,
          income: data.income,
          investment: data.investment,
          goal: data.goal,
          fire: data.fire,
          netWorthData: data.netWorthData,
          emergencyFund: normalisedEmergencyFund,
          loans: data.loans,
        };
        for (const key of SYNCED_BLOB_KEYS) {
          const value = pulledSections[key];
          if (value !== undefined) {
            lastSyncedSectionsRef.current[key] = JSON.stringify(value);
          }
        }
      }

      setLastSyncedAt(updatedAt ? new Date(updatedAt).toLocaleString() : new Date().toLocaleString());
      setSyncStatus('success');
      setTimeout(() => setSyncStatus('idle'), 3000);
      setAutoPushQueued(q => q + 1);
      setFirstPull('done');
    } catch (err: any) {
      if (isNetworkError(err)) {
        setSyncStatus('offline');
        setFirstPull(prev => (prev === 'done' ? 'done' : 'failed'));
        toast('Offline — showing last synced data');
      } else {
        console.error('Cloud pull error:', err);
        setSyncStatus('error');
        setFirstPull(prev => (prev === 'done' ? 'done' : 'failed'));
        toast(`Sync failed: ${err?.message ?? 'unknown error'}`);
      }
    } finally {
      pullInProgressRef.current = false;
    }
  }, [activeUserKey, toast, setExpenses, setPortfolio, setStocks, setIncome, setInvestment, setGoal, setFire, setNetWorthData, setHistory, setEmergencyFund, setLoans]);

  const triggerSync = useCallback(async (overrides?: any) => {
    if (!activeUserKey) return;
    if (syncInProgressRef.current) {
      pushPendingRef.current = true;
      return;
    }

    syncInProgressRef.current = true;
    setSyncStatus('syncing');

    try {
      const currentSections: Record<string, any> = {
        portfolio, stocks, income, investment, goal, fire, netWorthData, emergencyFund, loans,
      };
      const changedSections: Record<string, any> = {};
      for (const key of SYNCED_BLOB_KEYS) {
        const json = JSON.stringify(currentSections[key]);
        if (lastSyncedSectionsRef.current[key] !== json) {
          changedSections[key] = currentSections[key];
        }
      }

      const payload = {
        expenses,
        ...changedSections,
        deletedExpenseIds,
        ...overrides,
      };
      await pushToCloud(activeUserKey, payload);
      for (const key of SYNCED_BLOB_KEYS) {
        if (Object.prototype.hasOwnProperty.call(payload, key)) {
          lastSyncedSectionsRef.current[key] = JSON.stringify((payload as any)[key]);
        }
      }
      const pushedDeletions: string[] = payload.deletedExpenseIds || [];
      if (pushedDeletions.length > 0) {
        setDeletedExpenseIds(prev => prev.filter(id => !pushedDeletions.includes(id)));
      }
      setSyncStatus('success');
      setLastSyncedAt(new Date().toLocaleString());
      setTimeout(() => setSyncStatus('idle'), 3000);
    } catch (err: any) {
      if (isNetworkError(err)) {
        setSyncStatus('offline');
      } else {
        console.error('Cloud push error:', err);
        setSyncStatus('error');
      }
    } finally {
      syncInProgressRef.current = false;
      if (pushPendingRef.current) {
        pushPendingRef.current = false;
        setAutoPushQueued(q => q + 1);
      }
    }
  }, [activeUserKey, expenses, portfolio, stocks, income, investment, goal, fire, netWorthData, emergencyFund, loans, deletedExpenseIds, setDeletedExpenseIds]);

  const recordExpenseDeletion = useCallback((id: string): string[] => {
    const next = deletedExpenseIds.includes(id) ? deletedExpenseIds : [...deletedExpenseIds, id];
    setDeletedExpenseIds(next);
    return next;
  }, [deletedExpenseIds, setDeletedExpenseIds]);

  const restoreExpenseDeletion = useCallback((id: string): string[] => {
    const next = deletedExpenseIds.filter(x => x !== id);
    setDeletedExpenseIds(next);
    return next;
  }, [deletedExpenseIds, setDeletedExpenseIds]);

  const navigate = useCallback((tab: ActiveTab) => {
    setActiveTab(tab);
    setMoreOpen(false);
  }, []);

  const handleStatementImport = useCallback((imported: Expense) => {
    setExpenses(prev => {
      const next = [...prev, imported].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      );
      if (activeUserKey) void triggerSync({ expenses: next });
      return next;
    });
    toast(`Imported ${imported.name}`);
  }, [setExpenses, triggerSync, activeUserKey, toast]);

  useEffect(() => {
    if (activeUserKey) performCloudPull();
  }, [activeUserKey, performCloudPull]);

  useEffect(() => {
    if (!autoPushQueued || !activeUserKey) return;
    setAutoPushQueued(0);
    void triggerSync();
  }, [autoPushQueued, activeUserKey, triggerSync]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void performCloudPull();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [performCloudPull]);

  const [captureFocusKey, setCaptureFocusKey] = useState<string | null>(null);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove: (() => void) | undefined;

    const focus = (url: string | undefined) => {
      const key = url ? captureKeyFromUrl(url) : null;
      if (!key) return;
      setCaptureFocusKey(key);
      navigate('expenses');
    };

    void import('@capacitor/app').then(async ({ App }) => {
      const handle = await App.addListener('appUrlOpen', ({ url }) => focus(url));
      remove = () => void handle.remove();
      focus((await App.getLaunchUrl())?.url);
    });

    return () => remove?.();
  }, [navigate]);

  const backGuardRef = useRef(false);
  const moreOpenRef = useRef(moreOpen);
  const activeTabRef = useRef(activeTab);
  moreOpenRef.current = moreOpen;
  activeTabRef.current = activeTab;

  useEffect(() => {
    if ((moreOpen || activeTab !== 'expenses') && !backGuardRef.current) {
      backGuardRef.current = true;
      window.history.pushState({ cashflow: 'guard' }, '');
    }
  }, [moreOpen, activeTab]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    void startNativeShell({
      onBackButton: () => {
        if (moreOpenRef.current) {
          setMoreOpen(false);
          return true;
        }
        if (activeTabRef.current !== 'expenses') {
          setActiveTab('expenses');
          return true;
        }
        return false;
      },
    }).then(fn => {
      stop = fn;
    });
    return () => stop?.();
  }, []);

  useEffect(() => {
    const onPopState = () => {
      backGuardRef.current = false;
      if (moreOpenRef.current) setMoreOpen(false);
      else if (activeTabRef.current !== 'expenses') setActiveTab('expenses');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleLogout = async () => {
    await Promise.allSettled([revokeGmail('me'), revokeGmail('partner')]);
    await signOut();
    setSessionUserId(null);
    setIsGuest(false);
    window.localStorage.clear();
    window.location.reload();
  };

  useEffect(() => {
    void initAuth().catch(err => console.error('[Cashflow] auth init failed:', err));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('gmail_connected');
    const gmailError = params.get('gmail_error');
    if (!connected && !gmailError) return;

    if (connected === 'partner') {
      toast("Connected Partner's Gmail");
    } else if (connected === 'me') {
      toast('Connected your Gmail');
    } else if (connected) {
      toast('Connected Gmail');
    } else if (gmailError) {
      toast(`Gmail connection failed: ${gmailError}`);
    }

    params.delete('gmail_connected');
    params.delete('gmail_error');
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);
  }, [toast]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setSessionUserId(session.user.id);
        setUserMetadata(session.user.user_metadata);
        setIsGuest(false);
      }
      setAuthChecked(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        setSessionUserId(session.user.id);
        setUserMetadata(session.user.user_metadata);
        setIsGuest(false);
        window.localStorage.removeItem('isGuest');
      } else if (_event === 'SIGNED_OUT') {
        setSessionUserId(null);
        setUserMetadata(null);
      }
      setAuthChecked(true);
    });

    return () => subscription.unsubscribe();
  }, []);

  const handleEnterAsGuest = () => {
    setIsGuest(true);
    window.localStorage.setItem('isGuest', 'true');
  };

  if (!authChecked) {
    return <div className="app-shell min-h-screen bg-[#FAFAF9] md:bg-[#EFEFEC]" aria-busy="true" />;
  }

  if (!sessionUserId && !isGuest) {
    return <Login onGuestEnter={handleEnterAsGuest} />;
  }

  if (sessionUserId && firstPull !== 'done') {
    return (
      <div className="min-h-screen w-full bg-[#FAFAF9] md:bg-[#EFEFEC] flex justify-center">
        <div className="app-shell w-full md:max-w-[430px] lg:max-w-[520px] min-h-screen bg-[#FAFAF9] md:border-x md:border-[#E4E4E0] text-[#0B0B0C] font-body flex flex-col items-center justify-center gap-4 p-6 text-center">
          {firstPull === 'pending' ? (
            <>
              <RefreshCw size={28} className="animate-spin text-[#0B0B0C]" aria-hidden="true" />
              <p className="text-[14px] text-[#71717A]" role="status">
                Loading your data…
              </p>
            </>
          ) : (
            <>
              <CloudOff size={28} className="text-[#DC2626]" aria-hidden="true" />
              <p className="text-[16px] font-semibold text-[#0B0B0C]">Could not reach the cloud</p>
              <p className="text-[13px] text-[#71717A] max-w-[32ch]">
                Your data lives in the cloud, so it is not shown until it can be loaded. Nothing has
                been lost.
              </p>
              <button
                type="button"
                onClick={() => {
                  setFirstPull('pending');
                  void performCloudPull();
                }}
                className="mt-2 h-11 px-6 rounded-[12px] bg-[#0B0B0C] text-[#FAFAF9] text-[14px] font-medium border-0 cursor-pointer hover:bg-[#27272A] active:scale-[.98] transition-all"
              >
                Try again
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const renderContent = () => {
    const syncCallback = activeUserKey ? triggerSync : undefined;
    switch (activeTab) {
      case 'expenses':
        return (
          <Expenses
            expenses={expenses}
            setExpenses={setExpenses}
            income={income}
            setIncome={setIncome}
            onSync={syncCallback}
            onExpenseDeleted={recordExpenseDeletion}
            onExpenseRestored={restoreExpenseDeletion}
            captureFocusKey={captureFocusKey}
            onCaptureFocusHandled={() => setCaptureFocusKey(null)}
          />
        );
      case 'projection':
        return (
          <Projection
            expenses={expenses}
            income={income}
            setIncome={setIncome}
            netWorthData={netWorthData}
            setNetWorthData={setNetWorthData}
            loans={loans}
            onSync={syncCallback}
          />
        );
      case 'savings':
        return (
          <SavingsDashboard
            portfolio={portfolio}
            stocks={stocks}
            netWorthData={netWorthData}
            setNetWorthData={setNetWorthData}
            onSync={syncCallback || (async () => {})}
            expenses={expenses}
            income={income}
            emergencyFund={emergencyFund}
            setEmergencyFund={setEmergencyFund}
            onNavigate={navigate}
          />
        );
      case 'investment':
        return <InvestmentCalculator investment={investment} setInvestment={setInvestment} onSync={syncCallback} />;
      case 'goal':
        return (
          <SavingsGoal
            goal={goal}
            setGoal={setGoal}
            breakdown={breakdown}
            monthlySavings={netWorthData.monthlyRecurringSavings || 0}
            onNavigate={navigate}
            onSync={syncCallback}
          />
        );
      case 'networth':
        return (
          <NetWorth
            netWorthData={netWorthData}
            setNetWorthData={setNetWorthData}
            stocks={stocks}
            portfolio={portfolio}
            userKey={activeUserKey || undefined}
            history={history}
            setHistory={setHistory}
            onSync={syncCallback}
            loans={loans}
            income={income}
            expenses={expenses}
            onNavigate={navigate}
          />
        );
      case 'debts':
        return (
          <Debts
            loans={loans}
            setLoans={setLoans}
            netWorthData={netWorthData}
            expenses={expenses}
            emergencyFund={emergencyFund}
            onSync={syncCallback}
          />
        );
      case 'fire':
        return <FIRECalculator state={fire} setState={setFire} onSync={syncCallback} />;
      case 'portfolio':
        return <Portfolio assets={portfolio} setAssets={setPortfolio} onSync={syncCallback} />;
      case 'stocks':
        return <Stocks stocks={stocks} setStocks={setStocks} onSync={syncCallback} />;
      case 'stmt':
        return <StatementReview onImported={handleStatementImport} />;
      case 'chat':
        return <FinanceChat isGuest={isGuest} onNavigate={navigate} />;
      case 'data':
        return (
          <DataManagement
            expenses={expenses}
            portfolio={portfolio}
            stocks={stocks}
            income={income}
            investment={investment}
            goal={goal}
            fire={fire}
            netWorthData={netWorthData}
            emergencyFund={emergencyFund}
            loans={loans}
            userId={sessionUserId}
            accountEmail={userMetadata?.email}
            lastSyncedAt={lastSyncedAt}
            setExpenses={setExpenses}
            setPortfolio={setPortfolio}
            setStocks={setStocks}
            setIncome={setIncome}
            setInvestment={setInvestment}
            setGoal={setGoal}
            setFire={setFire}
            setNetWorthData={setNetWorthData}
            setEmergencyFund={setEmergencyFund}
            setLoans={setLoans}
            onLogout={handleLogout}
            onRetryPull={performCloudPull}
          />
        );
      default:
        return (
          <Expenses
            expenses={expenses}
            setExpenses={setExpenses}
            income={income}
            setIncome={setIncome}
            onSync={syncCallback}
            onExpenseDeleted={recordExpenseDeletion}
            onExpenseRestored={restoreExpenseDeletion}
            captureFocusKey={captureFocusKey}
            onCaptureFocusHandled={() => setCaptureFocusKey(null)}
          />
        );
    }
  };

  const syncing = syncStatus === 'syncing';
  const monthLabel = new Date()
    .toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    .toUpperCase();
  const settingsActive = moreOpen || isMoreDestination(activeTab);

  return (
    <div className="min-h-screen w-full bg-[#FAFAF9] md:bg-[#EFEFEC] flex justify-center">
      <div className="app-shell relative w-full md:max-w-[430px] lg:max-w-[520px] h-screen h-[100dvh] overflow-hidden flex flex-col bg-[#FAFAF9] text-[#0B0B0C] font-body md:border-x md:border-[#E4E4E0]">
        <header className="flex-none app-header-safe box-border flex items-center justify-between px-5 bg-[#FAFAF9] z-20">
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-5 h-5 rounded-[6px] bg-[#0B0B0C] flex items-center justify-center flex-none"
              aria-hidden="true"
            >
              <div className="w-2 h-2 rounded-full bg-[#FAFAF9]" />
            </div>
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-[#0B0B0C]">
              Cashflow
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-none">
            <span className="font-mono text-[11px] text-[#71717A] tracking-[0.02em] whitespace-nowrap mr-1">
              {monthLabel}
            </span>
            <button
              type="button"
              onClick={() => {
                void triggerSync();
              }}
              aria-label="Sync now"
              title={syncStatus === 'offline' ? 'Offline — changes are saved locally' : 'Sync now'}
              className="w-8 h-8 flex items-center justify-center rounded-[8px] border-0 bg-transparent text-[#71717A] hover:text-[#0B0B0C] hover:bg-[#F0F0ED] cursor-pointer transition-colors"
            >
              {syncStatus === 'offline' ? (
                <CloudOff size={16} aria-hidden="true" />
              ) : (
                <RefreshCw size={16} className={syncing ? 'animate-spin text-[#0B0B0C]' : ''} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              aria-label="Settings and tools"
              aria-expanded={moreOpen}
              aria-current={settingsActive ? 'page' : undefined}
              className={`w-8 h-8 flex items-center justify-center rounded-[8px] border-0 cursor-pointer transition-colors ${
                settingsActive
                  ? 'bg-[#F0F0ED] text-[#0B0B0C]'
                  : 'bg-transparent text-[#71717A] hover:text-[#0B0B0C] hover:bg-[#F0F0ED]'
              }`}
            >
              <Settings size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <main
          className={`relative flex-1 min-h-0 overflow-y-auto app-scroll px-5 pt-1 ${
            activeTab === 'chat' ? 'pb-0' : 'pb-6'
          }`}
        >
          <div className={activeTab === 'chat' ? 'flex flex-col min-h-full' : 'flex flex-col gap-3'}>
            {renderContent()}
          </div>
        </main>

        <BottomNav activeTab={activeTab} onNavigate={navigate} />

        <MoreSheet
          open={moreOpen}
          activeTab={activeTab}
          onNavigate={navigate}
          onClose={() => setMoreOpen(false)}
        />

        <Toast message={toastMessage} />
      </div>
    </div>
  );
};

const App: React.FC = () => (
  <ErrorBoundary>
    <AppMain />
  </ErrorBoundary>
);

export default App;
