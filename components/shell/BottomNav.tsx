import React from 'react';
import {
  CreditCard,
  Landmark,
  MessageCircle,
  ReceiptText,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import { ActiveTab } from '../../types';
import { PRIMARY_DESTINATIONS } from './navigation';

const TAB_ICONS: Partial<Record<ActiveTab, LucideIcon>> = {
  expenses: ReceiptText,
  networth: Landmark,
  debts: CreditCard,
  projection: TrendingUp,
  chat: MessageCircle,
};

export const BottomNav: React.FC<{
  activeTab: ActiveTab;
  onNavigate: (tab: ActiveTab) => void;
}> = ({ activeTab, onNavigate }) => (
  <nav
    aria-label="Primary"
    className="flex-none app-nav-safe h-[calc(72px+var(--safe-bottom))] box-border grid grid-cols-5 px-2 pb-[calc(8px+var(--safe-bottom))] bg-[rgba(250,250,249,0.92)] backdrop-blur-md border-t border-[#EAEAE7] z-20"
  >
    {PRIMARY_DESTINATIONS.map(d => {
      const active = activeTab === d.id;
      const Icon = TAB_ICONS[d.id] ?? ReceiptText;
      return (
        <button
          key={d.id}
          type="button"
          onClick={() => onNavigate(d.id)}
          aria-current={active ? 'page' : undefined}
          className={`flex flex-col items-center justify-center gap-1 border-0 bg-transparent cursor-pointer transition-colors ${
            active ? 'text-[#0B0B0C]' : 'text-[#A1A1AA] hover:text-[#71717A]'
          }`}
        >
          <Icon size={20} strokeWidth={active ? 2 : 1.75} aria-hidden="true" />
          <span className="text-[11px] font-medium whitespace-nowrap leading-none">
            {d.label}
          </span>
        </button>
      );
    })}
  </nav>
);
