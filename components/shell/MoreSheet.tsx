import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { ActiveTab } from '../../types';
import { MORE_DESTINATIONS } from './navigation';
import { IconBox } from '../ui';

export const MoreSheet: React.FC<{
  open: boolean;
  activeTab: ActiveTab;
  onNavigate: (tab: ActiveTab) => void;
  onClose: () => void;
}> = ({ open, activeTab, onNavigate, onClose }) => {
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      sheetRef.current
        ?.querySelector<HTMLButtonElement>('button[data-destination]')
        ?.focus();
    }
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div
        onClick={onClose}
        aria-hidden="true"
        data-testid="more-sheet-scrim"
        className="absolute inset-0 bg-[rgba(11,11,12,0.25)] z-30 animate-scrim-in"
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Settings and tools"
        className="absolute left-0 right-0 bottom-0 z-40 bg-[#FAFAF9] border-t border-[#EAEAE7] rounded-t-[20px] px-5 pt-3 app-sheet-safe shadow-[0_-8px_32px_rgba(11,11,12,0.12)] animate-sheet-in max-h-[82%] overflow-y-auto app-scroll"
      >
        <div className="w-9 h-1 rounded-full bg-[#E4E4E0] mx-auto mb-4" aria-hidden="true" />
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[17px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
            Settings &amp; Tools
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings and tools"
            className="w-8 h-8 flex items-center justify-center rounded-[8px] border-0 bg-transparent text-[#71717A] hover:text-[#0B0B0C] hover:bg-[#F0F0ED] cursor-pointer transition-colors"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          {MORE_DESTINATIONS.map(d => {
            const active = activeTab === d.id;
            return (
              <button
                key={d.id}
                type="button"
                data-destination={d.id}
                onClick={() => onNavigate(d.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center gap-3.5 px-3 py-2.5 rounded-[12px] border text-left cursor-pointer transition-colors ${
                  active
                    ? 'bg-white border-[#E4E4E0] shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                    : 'bg-transparent border-transparent hover:bg-white hover:border-[#EAEAE7]'
                }`}
              >
                <IconBox
                  icon={d.icon}
                  size={40}
                  tone={active ? 'primary' : 'neutral'}
                  className={active ? '!bg-[#0B0B0C] !text-[#FAFAF9]' : '!bg-[#F0F0ED] !text-[#0B0B0C]'}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-medium text-[#0B0B0C] leading-snug">
                    {d.id === 'data' ? 'Data & Gmail Sync' : d.title}
                  </span>
                  <span className="block mt-0.5 text-[12px] text-[#71717A] leading-snug">
                    {d.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
};
