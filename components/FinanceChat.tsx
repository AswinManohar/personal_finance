import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertCircle,
  Mail,
  RotateCcw,
  Send,
  Sparkles,
  User,
  Users,
} from 'lucide-react';
import type { ActiveTab } from '../types';
import {
  askFinanceChat,
  fetchChatStatus,
  type ChatStatus,
  type ChatTurn,
} from '../services/chatService';
import { newId } from '../utils/id';
import {
  Card,
  FormError,
  GhostButton,
  Input,
  Pill,
  PrimaryButton,
  ScreenTitle,
} from './ui';

interface FinanceChatProps {
  isGuest: boolean;
  onNavigate: (tab: ActiveTab) => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolsUsed?: string[];
  dataAsOf?: string;
}

const STARTER_PROMPTS = [
  'How much did we spend this month?',
  "Compare my spending vs my partner's in the last 30 days",
  'What are our recurring bills and subscriptions?',
  'What is our net worth and emergency fund runway?',
  'How much did we spend on Food this month?',
] as const;

export const FinanceChat: React.FC<FinanceChatProps> = ({ isGuest, onNavigate }) => {
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isGuest) return;
    let active = true;
    fetchChatStatus()
      .then(data => {
        if (active) setStatus(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isGuest]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages, sending]);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || sending || isGuest) return;

    const history: ChatTurn[] = messages.map(({ role, content }) => ({
      role,
      content,
    }));

    const userMsg: ChatMessage = {
      id: newId(),
      role: 'user',
      content: text,
    };

    setMessages(prev => [...prev, userMsg]);
    setDraft('');
    setError(null);
    setSending(true);

    try {
      const response = await askFinanceChat(text, history);
      const assistantMsg: ChatMessage = {
        id: newId(),
        role: 'assistant',
        content: response.reply,
        toolsUsed: response.tools_used,
        dataAsOf: response.data_as_of,
      };
      setMessages(prev => [...prev, assistantMsg]);
      setStatus(prev =>
        prev
          ? { ...prev, pending_captures_count: response.pending_captures_count }
          : prev,
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not reach Cashflow AI. Please try again.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(draft);
  };

  const handleReset = () => {
    setMessages([]);
    setError(null);
  };

  const showPartnerConnectHint =
    status !== null &&
    !status.connected_owners.includes('partner') &&
    status.partner_expense_count === 0;

  return (
    <div className="flex flex-col gap-3 max-w-[820px] w-full mx-auto">
      <div className="flex items-start justify-between gap-3">
        <ScreenTitle
          title="Ask Cashflow"
          subtitle="Questions across your and your partner's expenses and full finances"
        />
        {messages.length > 0 && (
          <GhostButton size="sm" onClick={handleReset} className="mt-2 flex-none">
            <RotateCcw size={15} />
            New chat
          </GhostButton>
        )}
      </div>

      {isGuest ? (
        <Card className="flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-field bg-[rgba(238,192,96,0.1)] text-tertiary flex items-center justify-center flex-none">
              <AlertCircle size={20} />
            </div>
            <div className="min-w-0">
              <p className="text-body font-bold text-on-surface">
                Sign in with Google required
              </p>
              <p className="mt-1 text-body text-secondary">
                Guest mode keeps data in your browser only. Sign in with Google to query your
                cloud household expenses, budgets, loans, and net worth with Ask Cashflow.
              </p>
            </div>
          </div>
          <FormError>
            Signing in with Google is required to query cloud finances.
          </FormError>
        </Card>
      ) : (
        <>
          {status && (
            <Card className="flex flex-wrap items-center justify-between gap-2 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-label text-secondary">
                  <User size={14} className="text-primary" />
                  <span>Me:</span>
                  <strong className="text-on-surface tabular-nums">
                    {status.me_expense_count}
                  </strong>
                </span>
                <span className="text-outline" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5 text-label text-secondary">
                  <Users size={14} className="text-tertiary" />
                  <span>Partner:</span>
                  <strong className="text-on-surface tabular-nums">
                    {status.partner_expense_count}
                  </strong>
                </span>
                {!status.configured && (
                  <Pill tone="negative">AI backend not configured</Pill>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {status.pending_captures_count > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('expenses')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[rgba(238,192,96,0.12)] text-tertiary text-label font-bold hover:bg-[rgba(238,192,96,0.2)] transition-colors cursor-pointer border-0"
                  >
                    <Mail size={13} />
                    {status.pending_captures_count} pending capture
                    {status.pending_captures_count === 1 ? '' : 's'} — Review
                  </button>
                )}
                {showPartnerConnectHint && (
                  <button
                    type="button"
                    onClick={() => onNavigate('data')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-container-high text-secondary hover:text-on-surface text-label font-semibold transition-colors cursor-pointer border-0"
                  >
                    <Mail size={13} />
                    Connect Partner&apos;s Gmail
                  </button>
                )}
              </div>
            </Card>
          )}

          {messages.length === 0 ? (
            <Card className="flex flex-col gap-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-field bg-[rgba(193,193,255,0.1)] text-primary flex items-center justify-center flex-none">
                  <Sparkles size={18} />
                </div>
                <div>
                  <p className="text-body font-bold text-on-surface">
                    Try asking about your household finances
                  </p>
                  <p className="text-label text-secondary">
                    Answers are computed directly from your cloud ledger and snapshots.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {STARTER_PROMPTS.map(prompt => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      void sendMessage(prompt);
                    }}
                    className="px-3.5 py-2 rounded-xl bg-surface-container-high text-on-surface text-caption font-medium text-left hover:bg-surface-bright transition-colors cursor-pointer border border-outline-variant/20 disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </Card>
          ) : (
            <div className="flex flex-col gap-3" aria-live="polite">
              {messages.map(msg =>
                msg.role === 'user' ? (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-card bg-primary/15 border border-primary/25 px-4 py-3 text-body text-on-surface whitespace-pre-wrap">
                      {msg.content}
                    </div>
                  </div>
                ) : (
                  <div key={msg.id} className="flex justify-start">
                    <div className="max-w-[92%] rounded-card bg-surface-container-low border border-outline-variant/15 px-4 py-3 flex flex-col gap-2.5">
                      <div className="space-y-2 text-body text-on-surface leading-relaxed [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-bold [&_strong]:text-on-surface [&_code]:bg-surface-container-high [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_table]:w-full [&_th]:text-left [&_th]:pr-3 [&_td]:pr-3">
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      </div>
                      {((msg.toolsUsed && msg.toolsUsed.length > 0) || msg.dataAsOf) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-outline-variant/12">
                          {msg.toolsUsed?.map(tool => (
                            <Pill key={tool} tone="neutral">
                              {tool}
                            </Pill>
                          ))}
                          {msg.dataAsOf && (
                            <span className="text-micro text-secondary tabular-nums ml-auto">
                              Data as of {msg.dataAsOf}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ),
              )}

              {sending && (
                <div className="flex justify-start">
                  <div
                    role="status"
                    className="rounded-card bg-surface-container-low border border-outline-variant/15 px-4 py-3 text-caption text-secondary flex items-center gap-2"
                  >
                    <Sparkles size={15} className="text-primary animate-pulse" />
                    Checking your finances…
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>
          )}

          <Card className="flex flex-col gap-2.5">
            <FormError>{error}</FormError>
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <Input
                type="text"
                aria-label="Ask a question"
                placeholder="Ask about spending, partner breakdown, net worth…"
                value={draft}
                onChange={e => setDraft(e.target.value)}
                disabled={sending}
                className="flex-1"
              />
              <PrimaryButton
                type="submit"
                size="md"
                disabled={sending || !draft.trim()}
                aria-label="Send question"
                className="flex-none"
              >
                <Send size={16} />
                {sending ? 'Sending…' : 'Send'}
              </PrimaryButton>
            </form>
          </Card>
        </>
      )}
    </div>
  );
};
