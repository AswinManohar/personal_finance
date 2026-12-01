import React, { useCallback, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Download,
  Upload,
  CheckCircle,
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  LogOut,
  Copy,
  WifiOff,
  Mail,
  Link2,
  Trash2,
  Cloud,
  Database,
  User,
  Key,
} from 'lucide-react';
import {
  Expense,
  ExpenseOwner,
  PortfolioAsset,
  Stock,
  ExpenseCategory,
  IncomeState,
  InvestmentState,
  SavingsGoal,
  FIREState,
  NetWorthState,
  InvestmentFrequency,
  AssetType,
  EmergencyFundState,
  Loan,
} from '../types';
import {
  pushToCloud,
  pullFromCloud,
  isNetworkError,
  generateIntegrationToken,
  getIntegrationTokens,
  revokeIntegrationToken,
} from '../services/supabaseService';
import {
  disconnectGmail,
  getGmailConnections,
  startGmailOAuth,
  syncGmail,
  type GmailConnectionSummary,
} from '../services/householdGmail';
import {
  authorize as authorizeNativeGmail,
  isAuthorized as isNativeGmailAuthorized,
  readConnectedEmail as readNativeGmailEmail,
  revoke as revokeNativeGmail,
} from '../services/gmailAuth';
import {
  pollSparkasse,
  readSparkasseOwnerStatus,
} from '../services/sparkasseCapture';
import {
  Card,
  DangerButton,
  FieldLabel,
  GhostButton,
  Pill,
  ScreenTitle,
  Tile,
} from './ui';
import { newId } from '../utils/id';
import { normaliseContributions, num } from '../utils/finance';
import { saveTextFile } from '../services/download';

interface DataManagementProps {
  expenses: Expense[];
  portfolio: PortfolioAsset[];
  stocks: Stock[];
  income: IncomeState;
  investment: InvestmentState;
  goal: SavingsGoal;
  fire: FIREState;
  netWorthData: NetWorthState;
  emergencyFund: EmergencyFundState;
  loans: Loan[];
  userId: string | null;
  /** Shown instead of the raw id, which is no longer a credential. */
  accountEmail?: string | null;
  lastSyncedAt: string | null;
  setExpenses: (data: Expense[]) => void;
  setPortfolio: (data: PortfolioAsset[]) => void;
  setStocks: (data: Stock[]) => void;
  setIncome: (data: IncomeState) => void;
  setInvestment: (data: InvestmentState) => void;
  setGoal: (data: SavingsGoal) => void;
  setFire: (data: FIREState) => void;
  setNetWorthData: (data: NetWorthState) => void;
  setEmergencyFund: (data: EmergencyFundState) => void;
  setLoans: (data: Loan[]) => void;
  onLogout: () => void;
  onRetryPull?: () => void;
}

interface NativeGmailSlotState {
  authorized: boolean;
  email: string | null;
  lastPolledAt: number;
  pending: number;
}

const emptyNativeSlot = (): NativeGmailSlotState => ({
  authorized: false,
  email: null,
  lastPolledAt: 0,
  pending: 0,
});

export const DataManagement: React.FC<DataManagementProps> = ({
  expenses,
  portfolio,
  stocks,
  income,
  investment,
  goal,
  fire,
  netWorthData,
  emergencyFund,
  loans,
  userId,
  accountEmail,
  lastSyncedAt,
  setExpenses,
  setPortfolio,
  setStocks,
  setIncome,
  setInvestment,
  setGoal,
  setFire,
  setNetWorthData,
  setEmergencyFund,
  setLoans,
  onLogout,
  onRetryPull,
}) => {
  const isNative = Capacitor.isNativePlatform();
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'error' | 'info' | 'offline';
    text: string;
  } | null>(null);

  const [tokens, setTokens] = useState<any[]>([]);
  const [isGeneratingToken, setIsGeneratingToken] = useState(false);
  const [newTokenText, setNewTokenText] = useState<string | null>(null);
  const [canEditLoansAndStocks, setCanEditLoansAndStocks] = useState(false);

  const [gmailConfigured, setGmailConfigured] = useState<boolean | null>(null);
  const [gmailConnections, setGmailConnections] = useState<GmailConnectionSummary[]>([]);
  const [nativeGmail, setNativeGmail] = useState<Record<ExpenseOwner, NativeGmailSlotState>>({
    me: emptyNativeSlot(),
    partner: emptyNativeSlot(),
  });
  const [gmailBusyOwner, setGmailBusyOwner] = useState<ExpenseOwner | null>(null);
  const [copiedOwner, setCopiedOwner] = useState<ExpenseOwner | null>(null);
  const [gmailError, setGmailError] = useState<string | null>(null);

  const activeUserKey = userId;

  const refreshNativeGmailState = useCallback(async () => {
    const [meAuth, partnerAuth] = await Promise.all([
      isNativeGmailAuthorized('me'),
      isNativeGmailAuthorized('partner'),
    ]);
    const meStatus = readSparkasseOwnerStatus('me');
    const partnerStatus = readSparkasseOwnerStatus('partner');
    setNativeGmail({
      me: {
        authorized: meAuth,
        email: meAuth ? readNativeGmailEmail('me') : null,
        lastPolledAt: meStatus.lastPolledAt,
        pending: meStatus.pending,
      },
      partner: {
        authorized: partnerAuth,
        email: partnerAuth ? readNativeGmailEmail('partner') : null,
        lastPolledAt: partnerStatus.lastPolledAt,
        pending: partnerStatus.pending,
      },
    });
  }, []);

  useEffect(() => {
    let active = true;
    if (isNative) {
      void refreshNativeGmailState();
    }
    if (!activeUserKey) return () => { active = false; };

    getIntegrationTokens(activeUserKey)
      .then(data => {
        if (active) setTokens(data);
      })
      .catch(console.error);

    if (!isNative) {
      getGmailConnections()
        .then(res => {
          if (!active) return;
          setGmailConfigured(res.configured);
          setGmailConnections(res.connections);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [activeUserKey, isNative, refreshNativeGmailState]);

  const handleConnectNativeGmail = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      const ok = await authorizeNativeGmail(owner);
      if (!ok) {
        setGmailError('Gmail authorization was cancelled or failed.');
        return;
      }
      await refreshNativeGmailState();
      setStatusMsg({
        type: 'success',
        text: owner === 'partner' ? "Connected Wife's Gmail." : 'Connected your Gmail.',
      });
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Failed to connect Gmail.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleSyncNativeGmail = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      const pending = await pollSparkasse(owner);
      await refreshNativeGmailState();
      const count = pending.filter(item => (item.owner ?? 'me') === owner).length;
      setStatusMsg({
        type: 'success',
        text: `Synced Gmail — ${count} pending capture${count === 1 ? '' : 's'}.`,
      });
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Gmail sync failed.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleDisconnectNativeGmail = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      await revokeNativeGmail(owner);
      await refreshNativeGmailState();
      setStatusMsg({
        type: 'success',
        text: owner === 'partner' ? "Disconnected Wife's Gmail." : 'Disconnected your Gmail.',
      });
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Failed to disconnect Gmail.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleConnectGmail = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      const { auth_url } = await startGmailOAuth(owner, window.location.origin);
      window.location.assign(auth_url);
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Failed to start Gmail connection.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleCopyGmailLink = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      const { auth_url } = await startGmailOAuth(owner);
      await navigator.clipboard.writeText(auth_url);
      setCopiedOwner(owner);
      setTimeout(() => setCopiedOwner(prev => (prev === owner ? null : prev)), 3000);
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Failed to generate connect link.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleSyncGmailOwner = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      const res = await syncGmail(owner);
      setGmailConnections(res.connections);
      setStatusMsg({
        type: res.failed_owners.length > 0 ? 'error' : 'success',
        text:
          res.failed_owners.length > 0
            ? `Gmail sync failed for ${res.failed_owners.join(', ')}.`
            : `Synced Gmail — ${res.new_captures} new capture${res.new_captures === 1 ? '' : 's'}.`,
      });
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Gmail sync failed.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleDisconnectGmail = async (owner: ExpenseOwner) => {
    setGmailBusyOwner(owner);
    setGmailError(null);
    try {
      await disconnectGmail(owner);
      setGmailConnections(prev => prev.filter(c => c.owner !== owner));
      setStatusMsg({
        type: 'success',
        text: owner === 'partner' ? "Disconnected Partner's Gmail." : 'Disconnected your Gmail.',
      });
    } catch (e: unknown) {
      setGmailError(e instanceof Error ? e.message : 'Failed to disconnect Gmail.');
    } finally {
      setGmailBusyOwner(null);
    }
  };

  const handleGenerateToken = async () => {
    if (!activeUserKey) return;
    setIsGeneratingToken(true);
    try {
      const tokenName = canEditLoansAndStocks ? 'Hermes (loans & stocks)' : 'Life OS Integration';
      const scope = canEditLoansAndStocks ? 'read_write' : 'read';
      const token = await generateIntegrationToken(activeUserKey, tokenName, scope);
      setNewTokenText(token);
      const updatedTokens = await getIntegrationTokens(activeUserKey);
      setTokens(updatedTokens);
    } catch (e: any) {
      setStatusMsg({ type: 'error', text: 'Failed to generate token: ' + e.message });
    } finally {
      setIsGeneratingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    try {
      await revokeIntegrationToken(id);
      setTokens(tokens.filter(t => t.id !== id));
      if (newTokenText) setNewTokenText(null);
    } catch (e: any) {
      setStatusMsg({ type: 'error', text: 'Failed to revoke token: ' + e.message });
    }
  };

  /** Pull then push, so one tap reconciles both directions. */
  const handleSyncNow = async () => {
    await handleCloudSyncPull();
    await handleCloudSyncPush();
  };

  const handleCloudSyncPush = async () => {
    if (!activeUserKey) return;
    setIsCloudSyncing(true);
    setStatusMsg(null);

    const payload = {
      expenses,
      portfolio,
      stocks,
      income,
      investment,
      goal,
      fire,
      netWorthData,
      emergencyFund,
      loans,
    };

    try {
      await pushToCloud(activeUserKey, payload);
      setStatusMsg({ type: 'success', text: 'Cloud backup updated successfully!' });
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (error: any) {
      if (isNetworkError(error)) {
        setStatusMsg({
          type: 'offline',
          text: 'Cloud unreachable. Check network or firewall settings.',
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: typeof error === 'object' ? error.message : String(error),
        });
      }
    } finally {
      setIsCloudSyncing(false);
    }
  };

  const handleCloudSyncPull = async () => {
    if (!activeUserKey) return;
    setIsCloudSyncing(true);
    setStatusMsg(null);

    try {
      const { data } = await pullFromCloud(activeUserKey);

      if (data.expenses) setExpenses(data.expenses);
      if (data.portfolio) setPortfolio(data.portfolio);
      if (data.stocks) setStocks(data.stocks);
      if (data.income) setIncome(data.income);
      if (data.investment) setInvestment(data.investment);
      if (data.goal) setGoal(data.goal);
      if (data.fire) setFire(data.fire);
      if (data.netWorthData) setNetWorthData(data.netWorthData);
      if (data.emergencyFund) {
        setEmergencyFund({
          targetAmount: num(data.emergencyFund.targetAmount),
          currentAmount: num(data.emergencyFund.currentAmount),
          contributions: normaliseContributions(data.emergencyFund.contributions),
        });
      }
      if (data.loans) setLoans(data.loans);

      setStatusMsg({ type: 'success', text: 'Data restored from cloud!' });
      setTimeout(() => setStatusMsg(null), 3000);
    } catch (error: any) {
      if (isNetworkError(error)) {
        setStatusMsg({
          type: 'offline',
          text: 'Could not connect to server. Restored from local only.',
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: typeof error === 'object' ? error.message : String(error),
        });
      }
    } finally {
      setIsCloudSyncing(false);
    }
  };

  const exportCSV = async (type: 'expenses' | 'portfolio' | 'stocks') => {
    const downloadCSV = async (content: string, filename: string) => {
      try {
        await saveTextFile(filename, content);
      } catch (e: any) {
        setStatusMsg({ type: 'error', text: `Export failed: ${e?.message ?? e}` });
      }
    };

    if (type === 'expenses') {
      const headers = ['Name,Category,Amount,Recurring'];
      const rows = expenses.map(e => `"${e.name}","${e.category}",${e.amount},${e.isRecurring}`);
      await downloadCSV([headers, ...rows].join('\n'), 'expenses.csv');
    } else if (type === 'portfolio') {
      const headers = [
        'Name,Type,Current Value,Monthly Investment,Return %,TER %,Tax Rate %,Frequency',
      ];
      const rows = portfolio.map(
        p =>
          `"${p.name}","${p.type}",${p.currentValue},${p.monthlyInvestment},${p.expectedReturn},${p.expenseRatio},${p.taxRate},"${p.frequency}"`,
      );
      await downloadCSV([headers, ...rows].join('\n'), 'portfolio.csv');
    } else if (type === 'stocks') {
      const headers = ['Symbol,Quantity,Buy Price,Frequency'];
      const rows = stocks.map(s => `"${s.symbol}",${s.quantity},${s.buyPrice},"${s.frequency}"`);
      await downloadCSV([headers, ...rows].join('\n'), 'stocks.csv');
    }
  };

  const handleImport = (
    e: React.ChangeEvent<HTMLInputElement>,
    type: 'expenses' | 'portfolio' | 'stocks',
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => setStatusMsg({ type: 'error', text: `Could not read ${file.name}.` });
    reader.onload = event => {
      const text = event.target?.result as string;
      if (!text) {
        setStatusMsg({ type: 'error', text: `${file.name} is empty.` });
        return;
      }
      const lines = text.split('\n');
      const dataRows = lines.slice(1).filter(line => line.trim() !== '');
      if (type === 'expenses') {
        const parsed: Expense[] = dataRows.map(row => {
          const parts = row.match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g) || [];
          return {
            id: newId(),
            name: parts[0]?.replace(/"/g, '') || 'Imported',
            category: (parts[1]?.replace(/"/g, '') || 'Other') as ExpenseCategory,
            amount: parseFloat(parts[2]) || 0,
            isRecurring: parts[3]?.toLowerCase() === 'true',
            date: new Date().toISOString().split('T')[0],
          };
        });
        setExpenses(parsed);
      } else if (type === 'portfolio') {
        const parsed: PortfolioAsset[] = dataRows.map(row => {
          const parts = row.match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g) || [];
          return {
            id: newId(),
            name: parts[0]?.replace(/"/g, '') || 'Imported',
            type: (parts[1]?.replace(/"/g, '') || 'OTHER') as AssetType,
            currentValue: parseFloat(parts[2]) || 0,
            monthlyInvestment: parseFloat(parts[3]) || 0,
            expectedReturn: parseFloat(parts[4]) || 0,
            expenseRatio: parseFloat(parts[5]) || 0,
            taxRate: parseFloat(parts[6]) || 0,
            frequency: (parts[7]?.replace(/"/g, '') || 'Monthly') as InvestmentFrequency,
          };
        });
        setPortfolio(parsed);
      } else if (type === 'stocks') {
        const parsed: Stock[] = dataRows.map(row => {
          const parts = row.match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g) || [];
          return {
            id: newId(),
            symbol: parts[0]?.replace(/"/g, '') || 'UNKNOWN',
            quantity: parseFloat(parts[1]) || 0,
            buyPrice: parseFloat(parts[2]) || 0,
            frequency: (parts[3]?.replace(/"/g, '') || 'One-time') as InvestmentFrequency,
          };
        });
        setStocks(parsed);
      }
      setStatusMsg({ type: 'success', text: `Imported ${type} successfully.` });
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const csvSets = [
    { key: 'expenses' as const, name: 'Expenses', count: `${expenses.length} records` },
    { key: 'portfolio' as const, name: 'Portfolio', count: `${portfolio.length} funds` },
    { key: 'stocks' as const, name: 'Stocks', count: `${stocks.length} holdings` },
  ];

  const showGmailSection = isNative || Boolean(userId);

  return (
    <div className="flex flex-col gap-3 w-full">
      <ScreenTitle
        title="Data & Gmail Sync"
        subtitle={
          userId
            ? 'Signed in with Google — cloud backup enabled.'
            : 'Local sandbox mode — data stored in browser only.'
        }
      />

      {statusMsg && (
        <div
          className={`p-3.5 rounded-[14px] text-[13px] flex items-center justify-between gap-3 border ${
            statusMsg.type === 'success'
              ? 'bg-[rgba(31,138,76,0.08)] text-[#1F8A4C] border-[rgba(31,138,76,0.2)]'
              : statusMsg.type === 'offline'
              ? 'bg-[#F5F5F3] text-[#71717A] border-[#E4E4E0]'
              : 'bg-[rgba(220,38,38,0.06)] text-[#DC2626] border-[rgba(220,38,38,0.2)]'
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            {statusMsg.type === 'success' ? (
              <CheckCircle size={17} className="flex-none" aria-hidden="true" />
            ) : statusMsg.type === 'offline' ? (
              <WifiOff size={17} className="flex-none" aria-hidden="true" />
            ) : (
              <AlertCircle size={17} className="flex-none" aria-hidden="true" />
            )}
            <span>{statusMsg.text}</span>
          </span>
          {statusMsg.type === 'offline' && onRetryPull && (
            <button
              type="button"
              onClick={onRetryPull}
              className="flex items-center gap-1 font-semibold flex-none text-[#0B0B0C] hover:opacity-75 transition-opacity border-0 bg-transparent cursor-pointer"
            >
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          )}
        </div>
      )}

      {/* ── Cloud sync ── */}
      <Card flush className={activeUserKey ? '' : 'opacity-65'}>
        <div className="px-4 py-3.5 border-b border-[#EAEAE7] flex items-center gap-3">
          <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
            <Cloud size={18} aria-hidden="true" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[14px] font-semibold text-[#0B0B0C]">Cloud Sync</p>
            <p className="mt-0.5 text-[12px] text-[#71717A] truncate">
              {activeUserKey
                ? lastSyncedAt
                  ? `Last synced: ${lastSyncedAt}`
                  : 'Connected — never synced'
                : 'Sign in with Google to enable'}
            </p>
          </div>
          {activeUserKey && (
            <span className="flex items-center gap-1.5 flex-none">
              <span className="w-2 h-2 rounded-full bg-[#1F8A4C]" />
              <span className="text-[11px] font-semibold text-[#1F8A4C]">Active</span>
            </span>
          )}
        </div>

        {activeUserKey ? (
          <div className="px-4 py-3 flex items-center justify-between gap-3">
            <span className="flex items-center gap-3 min-w-0">
              <RefreshCw size={16} className="text-[#71717A] flex-none" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-[#0B0B0C]">Sync now</span>
                <span className="block mt-0.5 text-[12px] text-[#71717A]">
                  Runs automatically — this just does it sooner
                </span>
              </span>
            </span>
            <GhostButton size="sm" onClick={handleSyncNow} disabled={isCloudSyncing}>
              <RefreshCw size={14} className={isCloudSyncing ? 'animate-spin' : ''} aria-hidden="true" />
              Sync
            </GhostButton>
          </div>
        ) : (
          <p className="px-4 py-3.5 text-[13px] text-[#71717A]">
            Sign in with Google on the login screen to enable cloud backup.
          </p>
        )}
      </Card>

      {showGmailSection && (
        <Card flush>
          <div className="px-4 py-3.5 border-b border-[#EAEAE7] flex items-center gap-3">
            <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
              <Mail size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0B0B0C]">Connected Gmail Inboxes</p>
              <p className="mt-0.5 text-[12px] text-[#71717A]">
                Sync Sparkasse Kontowecker alerts for you and your partner
              </p>
            </div>
          </div>

          {!isNative && gmailConfigured === false && (
            <div className="px-4 py-3 border-b border-[#F0F0ED] bg-[#F5F5F3] text-[#71717A] text-[12px] flex items-start gap-2">
              <AlertCircle size={15} className="flex-none mt-0.5 text-[#0B0B0C]" aria-hidden="true" />
              <span>
                Backend Gmail OAuth is not configured. Set{' '}
                <code className="font-mono text-[#0B0B0C]">GOOGLE_OAUTH_CLIENT_ID</code>,{' '}
                <code className="font-mono text-[#0B0B0C]">GOOGLE_OAUTH_CLIENT_SECRET</code>,{' '}
                <code className="font-mono text-[#0B0B0C]">GOOGLE_OAUTH_REDIRECT_URI</code>, and{' '}
                <code className="font-mono text-[#0B0B0C]">GMAIL_TOKEN_ENCRYPTION_KEY</code>.
              </span>
            </div>
          )}

          {gmailError && (
            <div
              role="alert"
              className="px-4 py-3 border-b border-[#F0F0ED] bg-[rgba(220,38,38,0.06)] text-[#DC2626] text-[12px] flex items-center gap-2"
            >
              <AlertCircle size={15} className="flex-none" aria-hidden="true" />
              <span>{gmailError}</span>
            </div>
          )}

          {isNative
            ? (
                [
                  { owner: 'me' as ExpenseOwner, label: 'My Gmail (Mobile)' },
                  { owner: 'partner' as ExpenseOwner, label: "Wife's Gmail (Mobile)" },
                ] as const
              ).map((slot, idx) => {
                const state = nativeGmail[slot.owner];
                const busy = gmailBusyOwner === slot.owner;
                return (
                  <div
                    key={slot.owner}
                    data-testid={`native-gmail-slot-${slot.owner}`}
                    className={`px-4 py-3.5 flex flex-col gap-3 ${
                      idx === 0 ? 'border-b border-[#F0F0ED]' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-[13px] font-semibold text-[#0B0B0C]">{slot.label}</p>
                        <Pill tone={state.authorized ? 'positive' : 'neutral'}>
                          {state.authorized ? 'Connected' : 'Not connected'}
                        </Pill>
                      </div>
                      {state.authorized ? (
                        <p className="mt-1 text-[12px] text-[#71717A] truncate">
                          {state.email ?? 'Connected Gmail account'}
                          {state.lastPolledAt > 0
                            ? ` · Last synced ${new Date(state.lastPolledAt).toLocaleString()}`
                            : ''}
                        </p>
                      ) : (
                        <p className="mt-1 text-[12px] text-[#71717A]">
                          {slot.owner === 'partner'
                            ? "Select your wife's Google account to capture her Sparkasse alerts"
                            : 'Authorize read-only access to your Sparkasse alerts'}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {state.authorized ? (
                        <>
                          <GhostButton
                            size="sm"
                            onClick={() => {
                              void handleSyncNativeGmail(slot.owner);
                            }}
                            disabled={busy}
                          >
                            <RefreshCw
                              size={14}
                              className={busy ? 'animate-spin' : ''}
                              aria-hidden="true"
                            />
                            Sync now
                          </GhostButton>
                          <button
                            type="button"
                            onClick={() => {
                              void handleDisconnectNativeGmail(slot.owner);
                            }}
                            disabled={busy}
                            className="h-10 px-3 rounded-[10px] text-[12px] font-semibold text-[#DC2626] hover:bg-[rgba(220,38,38,0.08)] transition-colors inline-flex items-center gap-1.5 border-0 bg-transparent cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            Disconnect
                          </button>
                        </>
                      ) : (
                        <GhostButton
                          size="sm"
                          onClick={() => {
                            void handleConnectNativeGmail(slot.owner);
                          }}
                          disabled={busy}
                        >
                          <Link2 size={14} aria-hidden="true" />
                          Connect
                        </GhostButton>
                      )}
                    </div>
                  </div>
                );
              })
            : (
                [
                  { owner: 'me' as ExpenseOwner, label: 'My Gmail', copyLabel: 'Copy connect link' },
                  {
                    owner: 'partner' as ExpenseOwner,
                    label: "Partner's Gmail",
                    copyLabel: 'Copy link for partner',
                  },
                ] as const
              ).map((slot, idx) => {
                const conn = gmailConnections.find(c => c.owner === slot.owner) ?? null;
                const busy = gmailBusyOwner === slot.owner;
                const disabled = busy || gmailConfigured === false;
                return (
                  <div
                    key={slot.owner}
                    className={`px-4 py-3.5 flex flex-col gap-3 ${
                      idx === 0 ? 'border-b border-[#F0F0ED]' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-[13px] font-semibold text-[#0B0B0C]">{slot.label}</p>
                        <Pill tone={conn ? 'positive' : 'neutral'}>
                          {conn ? 'Connected' : 'Not connected'}
                        </Pill>
                      </div>
                      {conn ? (
                        <p className="mt-1 text-[12px] text-[#71717A] truncate">
                          {conn.email} ·{' '}
                          {conn.last_polled_at
                            ? `Last synced ${new Date(conn.last_polled_at).toLocaleString()}`
                            : 'Never synced'}
                        </p>
                      ) : (
                        <p className="mt-1 text-[12px] text-[#71717A]">
                          {slot.owner === 'partner'
                            ? 'Connect directly or copy a 10-minute link for her device'
                            : 'Authorize read-only access to Sparkasse alerts'}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {conn ? (
                        <>
                          <GhostButton
                            size="sm"
                            onClick={() => {
                              void handleSyncGmailOwner(slot.owner);
                            }}
                            disabled={busy}
                          >
                            <RefreshCw
                              size={14}
                              className={busy ? 'animate-spin' : ''}
                              aria-hidden="true"
                            />
                            Sync now
                          </GhostButton>
                          <button
                            type="button"
                            onClick={() => {
                              void handleDisconnectGmail(slot.owner);
                            }}
                            disabled={busy}
                            className="h-10 px-3 rounded-[10px] text-[12px] font-semibold text-[#DC2626] hover:bg-[rgba(220,38,38,0.08)] transition-colors inline-flex items-center gap-1.5 border-0 bg-transparent cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            Disconnect
                          </button>
                        </>
                      ) : (
                        <>
                          <GhostButton
                            size="sm"
                            onClick={() => {
                              void handleConnectGmail(slot.owner);
                            }}
                            disabled={disabled}
                          >
                            <Link2 size={14} aria-hidden="true" />
                            Connect Gmail
                          </GhostButton>
                          <GhostButton
                            size="sm"
                            onClick={() => {
                              void handleCopyGmailLink(slot.owner);
                            }}
                            disabled={disabled}
                          >
                            {copiedOwner === slot.owner ? (
                              <>
                                <CheckCircle2 size={14} className="text-[#1F8A4C]" aria-hidden="true" />
                                Copied!
                              </>
                            ) : (
                              <>
                                <Copy size={14} aria-hidden="true" />
                                {slot.copyLabel}
                              </>
                            )}
                          </GhostButton>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
        </Card>
      )}

      {/* ── Export / import ── */}
      <Card flush>
        <div className="px-4 py-3.5 border-b border-[#EAEAE7] flex items-center gap-3">
          <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
            <Database size={18} aria-hidden="true" />
          </div>
          <div>
            <p className="text-[14px] font-semibold text-[#0B0B0C]">Export / Import</p>
            <p className="mt-0.5 text-[12px] text-[#71717A]">CSV backup and restore</p>
          </div>
        </div>
        {csvSets.map((set, i) => (
          <div
            key={set.key}
            className={`px-4 py-3 flex items-center justify-between gap-3 ${
              i < csvSets.length - 1 ? 'border-b border-[#F0F0ED]' : ''
            }`}
          >
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-[#0B0B0C]">{set.name}</p>
              <p className="mt-0.5 text-[12px] text-[#71717A] tabular-nums">{set.count}</p>
            </div>
            <div className="flex gap-2 flex-none">
              <GhostButton
                size="sm"
                onClick={() => {
                  void exportCSV(set.key);
                }}
              >
                <Download size={14} aria-hidden="true" /> Export
              </GhostButton>
              <label
                className="h-10 px-3 text-[12px] inline-flex items-center justify-center gap-1.5 rounded-[10px]
                  font-semibold border border-[#E4E4E0] bg-white text-[#0B0B0C] hover:bg-[#F5F5F3]
                  transition-colors cursor-pointer"
              >
                <Upload size={14} aria-hidden="true" /> Import
                <input
                  type="file"
                  accept=".csv"
                  aria-label={`Import ${set.name} CSV`}
                  className="hidden"
                  onChange={e => handleImport(e, set.key)}
                />
              </label>
            </div>
          </div>
        ))}
      </Card>

      {/* ── Session ── */}
      <Card flush>
        <div className="px-4 py-3.5 border-b border-[#EAEAE7] flex items-center gap-3">
          <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
            <User size={18} aria-hidden="true" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[14px] font-semibold text-[#0B0B0C]">
              {userId ? 'Google Account' : 'Guest Session'}
            </p>
            <p className="mt-0.5 text-[12px] text-[#71717A]">
              {userId ? 'Private cloud sync enabled' : 'Local data only — no cloud'}
            </p>
          </div>
          <Pill tone={userId ? 'positive' : 'neutral'}>{userId ? 'Synced' : 'Local Mode'}</Pill>
        </div>

        {userId && (
          <div className="px-4 py-3.5 border-b border-[#F0F0ED]">
            <FieldLabel className="mb-1">Signed in as</FieldLabel>
            <p className="text-[13px] font-semibold text-[#0B0B0C] break-all">
              {accountEmail ?? 'Google account'}
            </p>
            <p className="mt-1.5 text-[12px] text-[#71717A]">
              Your data is tied to this account. Sign in with it on another device to see the same
              figures.
            </p>
          </div>
        )}

        <div className="px-4 py-2.5">
          <DangerButton onClick={onLogout}>
            <LogOut size={15} aria-hidden="true" />
            {userId ? 'Exit Session' : 'Exit Guest Mode'}
          </DangerButton>
        </div>
      </Card>

      {/* ── Integrations ── */}
      {userId && (
        <Card flush>
          <div className="px-4 py-3.5 border-b border-[#EAEAE7] flex items-center gap-3">
            <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
              <Key size={18} aria-hidden="true" />
            </div>
            <div>
              <p className="text-[14px] font-semibold text-[#0B0B0C]">API Integrations</p>
              <p className="mt-0.5 text-[12px] text-[#71717A]">
                Service tokens for apps like Life OS
              </p>
            </div>
          </div>

          <div className="px-4 py-3.5">
            <div className="flex justify-between items-center gap-3 mb-3">
              <p className="text-[13px] text-[#71717A]">Active Tokens</p>
              <button
                type="button"
                onClick={handleGenerateToken}
                disabled={isGeneratingToken}
                className="h-9 px-3 rounded-[10px] border-0 bg-[#0B0B0C] text-[#FAFAF9] text-[12px] font-medium
                  cursor-pointer hover:bg-[#27272A] transition-colors flex-none disabled:opacity-50"
              >
                {isGeneratingToken ? 'Generating…' : '+ Generate Token'}
              </button>
            </div>

            <label className="mb-3.5 flex items-center gap-2 text-[12px] text-[#71717A] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={canEditLoansAndStocks}
                onChange={e => setCanEditLoansAndStocks(e.target.checked)}
                className="w-4 h-4 rounded border-[#E4E4E0] text-[#0B0B0C] focus:ring-0"
              />
              Can edit loans &amp; stocks
            </label>

            {newTokenText && (
              <div className="mb-3.5 p-3.5 rounded-[12px] bg-[rgba(31,138,76,0.08)] border border-[rgba(31,138,76,0.2)]">
                <p className="mb-1 text-[12px] font-semibold text-[#1F8A4C]">
                  New token generated — copy it now, it will not be shown again.
                </p>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-mono text-[12px] text-[#0B0B0C] break-all select-all">
                    {newTokenText}
                  </p>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(newTokenText)}
                    aria-label="Copy token"
                    className="w-9 h-9 flex items-center justify-center flex-none rounded-[8px] border-0 bg-transparent text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
                  >
                    <Copy size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {tokens.length === 0 ? (
              <p className="text-[12px] text-[#71717A]">No active tokens.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {tokens.map(token => (
                  <Tile key={token.id}>
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="block text-[13px] font-semibold text-[#0B0B0C] truncate">
                          {token.token_name}
                        </span>
                        {token.scope === 'read_write' && (
                          <span className="flex-none px-1.5 py-0.5 rounded-[6px] bg-[rgba(110,86,207,0.1)] text-[#6E56CF] text-[10px] font-semibold">
                            can edit
                          </span>
                        )}
                      </span>
                      <span className="block mt-0.5 text-[11px] text-[#71717A]">
                        Created {new Date(token.created_at).toLocaleDateString()}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRevokeToken(token.id)}
                      className="h-9 px-3 rounded-[8px] border-0 bg-transparent text-[12px] font-medium text-[#DC2626] hover:bg-[rgba(220,38,38,0.08)] transition-colors flex-none cursor-pointer"
                    >
                      Revoke
                    </button>
                  </Tile>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
};
