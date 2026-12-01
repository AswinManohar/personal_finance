import { supabase } from './supabaseService';
import { apiUrl } from './apiBase';
import {
  Expense,
  ExpenseCategory,
  ExpenseOwner,
  RecurringFrequency,
} from '../types';
import { newId } from '../utils/id';
import { resolveExpenseDate } from '../utils/expenseDate';

export type PendingCaptureKind = 'clean' | 'flagged' | 'incoming' | 'settlement';

export interface GmailConnectionSummary {
  owner: ExpenseOwner;
  email: string;
  last_polled_at: string | null;
  last_capture_at: string | null;
  last_suspicious_at: string | null;
  last_poll_failed_at: string | null;
}

export interface GmailConnectionsResponse {
  configured: boolean;
  connections: GmailConnectionSummary[];
}

export interface PendingGmailCapture {
  id: string;
  owner: ExpenseOwner;
  dedup_key: string;
  message_id: string;
  kind: PendingCaptureKind;
  counterparty: string;
  amount: number | null;
  raw_line: string;
  reason: string | null;
  posted_at: string;
}

export interface GmailSyncResult {
  synced: number;
  new_captures: number;
  failed_owners: string[];
  connections: GmailConnectionSummary[];
}

export interface ConfirmGmailCapturePayload {
  name: string;
  amount: number;
  category: ExpenseCategory;
  date: string;
  owner?: ExpenseOwner;
  vendor?: string;
  is_essential?: boolean;
}

export interface StartGmailOAuthResponse {
  auth_url: string;
  owner: ExpenseOwner;
}

export interface ConfirmGmailCaptureResult {
  expense: Expense;
  capture_id: string;
}

export interface DismissGmailCaptureResult {
  capture_id: string;
  status: 'dismissed';
}

const VALID_CATEGORIES = new Set<string>(Object.values(ExpenseCategory));
const VALID_FREQUENCIES = new Set<string>(['weekly', 'bi-weekly', 'monthly', 'quarterly', 'yearly']);
const VALID_KINDS = new Set<string>(['clean', 'flagged', 'incoming', 'settlement']);

export const isHouseholdCaptureAddable = (kind: PendingCaptureKind): boolean =>
  kind === 'clean' || kind === 'flagged';

export const hasSupabaseSession = async (): Promise<boolean> => {
  if (!supabase?.auth) return false;
  try {
    const { data } = await supabase.auth.getSession();
    return Boolean(data?.session?.access_token);
  } catch {
    return false;
  }
};

const authHeader = async (): Promise<Record<string, string>> => {
  const session = supabase?.auth
    ? (await supabase.auth.getSession()).data.session
    : null;
  if (!session?.access_token) throw new Error('Not signed in');
  return { Authorization: `Bearer ${session.access_token}` };
};

const parseErrorMessage = async (res: Response): Promise<string> => {
  const body: unknown = await res.json().catch(() => null);
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (detail && typeof detail === 'object' && 'message' in detail) {
      const msg = (detail as { message: unknown }).message;
      if (typeof msg === 'string' && msg.trim()) return msg;
    }
  }
  return `Request failed (${res.status})`;
};

const parseOwner = (value: unknown): ExpenseOwner =>
  value === 'partner' ? 'partner' : 'me';

const parseCategory = (value: unknown): ExpenseCategory =>
  typeof value === 'string' && VALID_CATEGORIES.has(value)
    ? (value as ExpenseCategory)
    : ExpenseCategory.OTHER;

const parseFrequency = (value: unknown): RecurringFrequency | undefined =>
  typeof value === 'string' && VALID_FREQUENCIES.has(value)
    ? (value as RecurringFrequency)
    : undefined;

const parseNullableString = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

const parseConnection = (raw: unknown): GmailConnectionSummary | null => {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.email !== 'string') return null;
  return {
    owner: parseOwner(row.owner),
    email: row.email,
    last_polled_at: parseNullableString(row.last_polled_at),
    last_capture_at: parseNullableString(row.last_capture_at),
    last_suspicious_at: parseNullableString(row.last_suspicious_at),
    last_poll_failed_at: parseNullableString(row.last_poll_failed_at),
  };
};

const parsePendingCapture = (raw: unknown): PendingGmailCapture | null => {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.counterparty !== 'string') return null;
  const kindRaw = typeof row.kind === 'string' && VALID_KINDS.has(row.kind)
    ? (row.kind as PendingCaptureKind)
    : 'flagged';
  const parsedAmount = row.amount === null || row.amount === undefined
    ? null
    : Number(row.amount);
  return {
    id: row.id,
    owner: parseOwner(row.owner),
    dedup_key: typeof row.dedup_key === 'string' ? row.dedup_key : row.id,
    message_id: typeof row.message_id === 'string' ? row.message_id : '',
    kind: kindRaw,
    counterparty: row.counterparty,
    amount: parsedAmount !== null && Number.isFinite(parsedAmount) ? parsedAmount : null,
    raw_line: typeof row.raw_line === 'string' ? row.raw_line : row.counterparty,
    reason: parseNullableString(row.reason),
    posted_at: typeof row.posted_at === 'string' ? row.posted_at : new Date().toISOString(),
  };
};

export const mapBackendExpense = (
  raw: Record<string, unknown>,
  fallbackDate: string,
): Expense => {
  const dateRaw = typeof raw.date === 'string' ? raw.date : null;
  const createdAtRaw = typeof raw.created_at === 'string' ? raw.created_at : null;
  const isRecurring = Boolean(raw.is_recurring ?? raw.isRecurring);
  const rawSub = raw.is_subscription ?? raw.isSubscription;
  const isSubscription = typeof rawSub === 'boolean' ? rawSub : undefined;
  const rawEssential = raw.is_essential ?? raw.isEssential;
  const vendorRaw = typeof raw.vendor === 'string' && raw.vendor.length > 0 ? raw.vendor : undefined;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    name: typeof raw.name === 'string' ? raw.name : '',
    amount: Number(raw.amount) || 0,
    category: parseCategory(raw.category),
    vendor: vendorRaw,
    isRecurring,
    recurringFrequency: isRecurring
      ? parseFrequency(raw.recurring_frequency ?? raw.recurringFrequency)
      : undefined,
    isSubscription: isRecurring ? isSubscription : undefined,
    isEssential: typeof rawEssential === 'boolean' ? rawEssential : undefined,
    date: dateRaw || (createdAtRaw ? resolveExpenseDate({ date: dateRaw, created_at: createdAtRaw }) : fallbackDate),
    owner: parseOwner(raw.owner),
  };
};

export const getGmailConnections = async (): Promise<GmailConnectionsResponse> => {
  const res = await fetch(apiUrl('/api/gmail/connections'), {
    method: 'GET',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  const list = Array.isArray(data.connections)
    ? data.connections.map(parseConnection).filter((c): c is GmailConnectionSummary => c !== null)
    : [];
  return {
    configured: Boolean(data.configured),
    connections: list,
  };
};

export const startGmailOAuth = async (
  owner: ExpenseOwner,
  returnTo?: string,
): Promise<StartGmailOAuthResponse> => {
  const payload: { owner: ExpenseOwner; return_to?: string } = { owner };
  if (returnTo) payload.return_to = returnTo;
  const res = await fetch(apiUrl('/api/gmail/oauth/start'), {
    method: 'POST',
    headers: {
      ...(await authHeader()),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  if (typeof data.auth_url !== 'string' || !data.auth_url) {
    throw new Error('Backend did not return an authorization URL');
  }
  return {
    auth_url: data.auth_url,
    owner: parseOwner(data.owner ?? owner),
  };
};

export const disconnectGmail = async (owner: ExpenseOwner): Promise<void> => {
  const res = await fetch(apiUrl(`/api/gmail/connections/${encodeURIComponent(owner)}`), {
    method: 'DELETE',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
};

export const syncGmail = async (owner?: ExpenseOwner): Promise<GmailSyncResult> => {
  const query = owner ? `?owner=${encodeURIComponent(owner)}` : '';
  const res = await fetch(apiUrl(`/api/gmail/sync${query}`), {
    method: 'POST',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  const connections = Array.isArray(data.connections)
    ? data.connections.map(parseConnection).filter((c): c is GmailConnectionSummary => c !== null)
    : [];
  return {
    synced: Number(data.synced) || 0,
    new_captures: Number(data.new_captures) || 0,
    failed_owners: Array.isArray(data.failed_owners)
      ? data.failed_owners.filter((o): o is string => typeof o === 'string')
      : [],
    connections,
  };
};

export const getPendingGmailCaptures = async (): Promise<PendingGmailCapture[]> => {
  const res = await fetch(apiUrl('/api/gmail/pending'), {
    method: 'GET',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  if (!Array.isArray(data.items)) return [];
  return data.items
    .map(parsePendingCapture)
    .filter((item): item is PendingGmailCapture => item !== null);
};

export const confirmGmailCapture = async (
  captureId: string,
  payload: ConfirmGmailCapturePayload,
): Promise<ConfirmGmailCaptureResult> => {
  const res = await fetch(apiUrl(`/api/gmail/pending/${encodeURIComponent(captureId)}/confirm`), {
    method: 'POST',
    headers: {
      ...(await authHeader()),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  const expenseRaw = (data.expense && typeof data.expense === 'object'
    ? data.expense
    : {}) as Record<string, unknown>;
  return {
    expense: mapBackendExpense(expenseRaw, payload.date),
    capture_id: typeof data.capture_id === 'string' ? data.capture_id : captureId,
  };
};

export const dismissGmailCapture = async (
  captureId: string,
): Promise<DismissGmailCaptureResult> => {
  const res = await fetch(apiUrl(`/api/gmail/pending/${encodeURIComponent(captureId)}/dismiss`), {
    method: 'POST',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  return {
    capture_id: typeof data.capture_id === 'string' ? data.capture_id : captureId,
    status: 'dismissed',
  };
};
