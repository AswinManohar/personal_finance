import { supabase } from './supabaseService';
import { apiUrl } from './apiBase';
import type { ExpenseOwner } from '../types';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatStatus {
  configured: boolean;
  model: string;
  expense_count: number;
  me_expense_count: number;
  partner_expense_count: number;
  pending_captures_count: number;
  connected_owners: ExpenseOwner[];
}

export interface ChatResponse {
  reply: string;
  tools_used: string[];
  data_as_of: string;
  pending_captures_count: number;
}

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

const parseOwners = (raw: unknown): ExpenseOwner[] => {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is ExpenseOwner => v === 'me' || v === 'partner');
};

export const fetchChatStatus = async (): Promise<ChatStatus> => {
  const res = await fetch(apiUrl('/api/chat/status'), {
    method: 'GET',
    headers: await authHeader(),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  return {
    configured: Boolean(data.configured),
    model: typeof data.model === 'string' ? data.model : '',
    expense_count: Number(data.expense_count) || 0,
    me_expense_count: Number(data.me_expense_count) || 0,
    partner_expense_count: Number(data.partner_expense_count) || 0,
    pending_captures_count: Number(data.pending_captures_count) || 0,
    connected_owners: parseOwners(data.connected_owners),
  };
};

export const askFinanceChat = async (
  message: string,
  history: ChatTurn[],
): Promise<ChatResponse> => {
  const res = await fetch(apiUrl('/api/chat/ask'), {
    method: 'POST',
    headers: {
      ...(await authHeader()),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message, history }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res));
  const data = (await res.json()) as Record<string, unknown>;
  return {
    reply: typeof data.reply === 'string' ? data.reply : '',
    tools_used: Array.isArray(data.tools_used)
      ? data.tools_used.filter((t): t is string => typeof t === 'string')
      : [],
    data_as_of: typeof data.data_as_of === 'string' ? data.data_as_of : '',
    pending_captures_count: Number(data.pending_captures_count) || 0,
  };
};
