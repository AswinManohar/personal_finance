import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  Mail,
  RotateCcw,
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
import { FormError } from './ui';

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
  'Where are we overspending?',
  "Compare my spending vs my wife's in the last 30 days",
  'Which debt should we pay off first?',
  'What are our recurring bills and subscriptions?',
  'Forecast our expenses for the next 3 months',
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

  if (isGuest) {
    return (
      <section data-screen-label="Chat" className="flex flex-col gap-5 pt-6">
        <div className="flex flex-col gap-3">
          <h1 className="text-[28px] font-medium tracking-[-0.035em] leading-[1.15] text-[#0B0B0C]">
            Ask anything about your money.
          </h1>
          <p className="text-[14px] leading-[1.5] text-[#71717A]">
            Answers use your expenses, net worth, debts and projection.
          </p>
        </div>

        <div className="bg-white border border-[#EAEAE7] rounded-[14px] p-5 flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-[10px] bg-[#F0F0ED] text-[#0B0B0C] flex items-center justify-center flex-none">
              <AlertCircle size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0B0B0C]">
                Sign in with Google required
              </p>
              <p className="mt-1 text-[13px] leading-[1.5] text-[#71717A]">
                Guest mode keeps data in your browser only. Sign in with Google to query your
                cloud household expenses, budgets, loans, and net worth with Ask Cashflow.
              </p>
            </div>
          </div>
          <FormError>
            Signing in with Google is required to query cloud finances.
          </FormError>
        </div>
      </section>
    );
  }

  return (
    <section
      data-screen-label="Chat"
      className="flex flex-col flex-1 min-h-full"
    >
      <div className="flex flex-col gap-5 flex-1 pb-4">
        {messages.length > 0 && (
          <div className="flex items-center justify-between gap-2 pt-1">
            {status ? (
              <div className="flex items-center gap-2 text-[12px] text-[#71717A] tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <User size={12} aria-hidden="true" />
                  Me: <strong className="font-medium text-[#0B0B0C]">{status.me_expense_count}</strong>
                </span>
                <span className="text-[#D4D4CE]" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Users size={12} aria-hidden="true" />
                  Partner: <strong className="font-medium text-[#0B0B0C]">{status.partner_expense_count}</strong>
                </span>
              </div>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border border-[#EAEAE7] bg-white text-[12px] font-medium text-[#71717A] hover:text-[#0B0B0C] hover:bg-[#F5F5F3] cursor-pointer transition-colors"
            >
              <RotateCcw size={13} aria-hidden="true" />
              New chat
            </button>
          </div>
        )}

        {messages.length === 0 ? (
          <>
            <div className="flex flex-col gap-3 pt-6">
              <h1 className="m-0 text-[28px] font-medium tracking-[-0.035em] leading-[1.15] text-[#0B0B0C]">
                Ask anything about your money.
              </h1>
              <p className="m-0 text-[14px] leading-[1.5] text-[#71717A]">
                Answers use your expenses, net worth, debts and projection.
              </p>

              {status && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-[#71717A] tabular-nums">
                    <User size={13} className="text-[#71717A]" aria-hidden="true" />
                    <span>
                      Me: <strong className="font-medium text-[#0B0B0C]">{status.me_expense_count}</strong>
                    </span>
                    <span className="text-[#D4D4CE]" aria-hidden="true">·</span>
                    <Users size={13} className="text-[#71717A]" aria-hidden="true" />
                    <span>
                      Partner: <strong className="font-medium text-[#0B0B0C]">{status.partner_expense_count}</strong>
                    </span>
                  </span>

                  {!status.configured && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-[6px] bg-[rgba(220,38,38,0.08)] text-[#DC2626] text-[11px] font-medium">
                      AI backend not configured
                    </span>
                  )}

                  {status.pending_captures_count > 0 && (
                    <button
                      type="button"
                      onClick={() => onNavigate('expenses')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F0F0ED] hover:bg-[#EAEAE7] text-[#0B0B0C] text-[12px] font-medium border-0 cursor-pointer transition-colors"
                    >
                      <Mail size={12} aria-hidden="true" />
                      {status.pending_captures_count} pending capture
                      {status.pending_captures_count === 1 ? '' : 's'}
                    </button>
                  )}

                  {showPartnerConnectHint && (
                    <button
                      type="button"
                      onClick={() => onNavigate('data')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#EAEAE7] hover:bg-[#F5F5F3] text-[#71717A] hover:text-[#0B0B0C] text-[12px] font-medium cursor-pointer transition-colors"
                    >
                      <Mail size={12} aria-hidden="true" />
                      Connect Partner&apos;s Gmail
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 mt-auto pt-4">
              {STARTER_PROMPTS.map(prompt => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    void sendMessage(prompt);
                  }}
                  className="flex justify-between items-center gap-3 border border-[#EAEAE7] bg-white hover:bg-[#F5F5F3] rounded-[12px] px-4 py-3.5 text-[14px] text-[#0B0B0C] text-left cursor-pointer transition-colors disabled:opacity-50"
                >
                  <span>{prompt}</span>
                  <ArrowUpRight size={18} className="text-[#A1A1AA] flex-none" aria-hidden="true" />
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-5" aria-live="polite">
            {messages.map(msg =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] bg-[#0B0B0C] text-[#FAFAF9] px-3.5 py-2.5 rounded-[14px_14px_4px_14px] text-[14px] leading-[1.55] whitespace-pre-wrap">
                    {msg.content}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="flex justify-start">
                  <div className="max-w-[92%] text-[#0B0B0C] py-0.5 flex flex-col gap-2">
                    <div className="space-y-2 text-[14px] leading-[1.55] text-[#0B0B0C] [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:font-semibold [&_strong]:text-[#0B0B0C] [&_code]:bg-[#F0F0ED] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:font-mono [&_code]:text-[12px] [&_table]:w-full [&_th]:text-left [&_th]:pr-3 [&_td]:pr-3">
                      <ReactMarkdown
                        disallowedElements={['img']}
                        unwrapDisallowed
                        components={{
                          a: ({ node: _node, ...props }) => (
                            <a {...props} target="_blank" rel="noopener noreferrer" />
                          ),
                        }}
                      >
                        {msg.content}
                      </ReactMarkdown>
                    </div>
                    {((msg.toolsUsed && msg.toolsUsed.length > 0) || msg.dataAsOf) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {msg.toolsUsed?.map(tool => (
                          <span
                            key={tool}
                            className="inline-flex items-center px-2 py-0.5 rounded-[6px] bg-[#F0F0ED] text-[#71717A] font-mono text-[11px]"
                          >
                            {tool}
                          </span>
                        ))}
                        {msg.dataAsOf && (
                          <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums ml-auto">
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
                  aria-label="Checking your finances"
                  className="flex items-center gap-1 py-1"
                >
                  {[0, 1, 2].map(i => (
                    <span
                      key={i}
                      aria-hidden="true"
                      className="w-[6px] h-[6px] rounded-full bg-[#0B0B0C] animate-blink"
                      style={{ animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="sticky bottom-0 -mx-5 px-5 py-3 bg-gradient-to-b from-transparent via-[#FAFAF9] to-[#FAFAF9]">
        {error && <FormError className="mb-2 px-1">{error}</FormError>}
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 bg-white border border-[#E4E4E0] rounded-[14px] pl-4 pr-1.5 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
        >
          <input
            type="text"
            aria-label="Ask a question"
            placeholder="Ask Cashflow…"
            value={draft}
            onChange={e => setDraft(e.target.value)}
            disabled={sending}
            className="flex-1 min-w-0 h-9 border-0 p-0 bg-transparent outline-none focus:ring-0 focus:outline-none shadow-none text-[15px] text-[#0B0B0C] placeholder:text-[#A1A1AA]"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            aria-label="Send question"
            className="w-9 h-9 flex-none border-0 rounded-[10px] bg-[#0B0B0C] text-[#FAFAF9] flex items-center justify-center cursor-pointer transition-opacity disabled:opacity-35 disabled:cursor-default"
          >
            <ArrowUp size={18} aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );
};
