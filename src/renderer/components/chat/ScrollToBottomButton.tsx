import React from "react";
import { ArrowDown } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";

export interface ScrollToBottomButtonProps {
  visible: boolean;
  locale: UiLocale;
  onClick: () => void;
}

export const ScrollToBottomButton: React.FC<ScrollToBottomButtonProps> = React.memo(
  ({ visible, locale, onClick }) => {
    if (!visible) return null;
    const label = t(locale, "chat.scrollToBottom");
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4">
        <button
          type="button"
          data-testid="chat-scroll-to-bottom-btn"
          onClick={onClick}
          title={label}
          aria-label={label}
          className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-medium border border-zinc-200/90 dark:border-zinc-700/90 bg-white/95 dark:bg-[#191d26]/95 backdrop-blur-md text-zinc-700 dark:text-zinc-200 shadow-md shadow-zinc-950/10 dark:shadow-black/35 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-white dark:hover:bg-[#1f2430] active:scale-[0.98] transition-all cursor-pointer"
        >
          <ArrowDown className="w-3.5 h-3.5 shrink-0" />
          <span>{label}</span>
        </button>
      </div>
    );
  },
);
