import React, { useMemo } from "react";
import { Sparkles } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";

export interface EmptyWelcomeProps {
  projectCount: number;
  recentProjectNames: string[];
  locale: UiLocale;
  onAddProject: () => void;
  onPickPrompt: (prompt: string) => void;
}

export const EmptyWelcome: React.FC<EmptyWelcomeProps> = React.memo(
  ({ projectCount, recentProjectNames, locale, onAddProject, onPickPrompt }) => {
    const sampleName = recentProjectNames[0] ?? t(locale, "chat.welcomeSampleFallback");
    const prompts = useMemo(
      () => [
        {
          title: t(locale, "chat.welcomePrompt1Title"),
          prompt: t(locale, "chat.welcomePrompt1Body"),
        },
        {
          title: t(locale, "chat.welcomePrompt2Title", { name: sampleName }),
          prompt: t(locale, "chat.welcomePrompt2Body", { name: sampleName }),
        },
        {
          title: t(locale, "chat.welcomePrompt3Title"),
          prompt: t(locale, "chat.welcomePrompt3Body"),
        },
        {
          title: t(locale, "chat.welcomePrompt4Title"),
          prompt: t(locale, "chat.welcomePrompt4Body", { name: sampleName }),
        },
      ],
      [locale, sampleName],
    );

    return (
      <div className="pt-14 pb-6 flex flex-col items-center text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 flex items-center justify-center">
          <Sparkles className="w-7 h-7 text-indigo-500" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-[21px] font-semibold tracking-tight">
            {t(locale, "chat.welcomeHeading")}
          </h1>
          <p className="text-[13px] text-zinc-500 dark:text-zinc-400 max-w-md">
            {t(locale, "chat.welcomeSubtitle")}
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-3 py-1 rounded-full text-[11.5px] bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-300 max-w-full">
          <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
          <span className="whitespace-nowrap">
            {projectCount > 0
              ? t(locale, "chat.welcomeProjectsDetected", { count: projectCount })
              : t(locale, "chat.welcomeProjectsScanning")}
          </span>
          <button
            type="button"
            onClick={onAddProject}
            className="text-indigo-500 hover:underline font-medium cursor-pointer ml-1 whitespace-nowrap shrink-0"
          >
            {t(locale, "chat.welcomeAddFolder")}
          </button>
        </div>

        <div className="grid grid-cols-1 @[440px]:grid-cols-2 gap-2.5 w-full max-w-xl pt-2">
          {prompts.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onPickPrompt(item.prompt)}
              className="text-left p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#161a22] hover:border-indigo-500/40 hover:bg-zinc-100/70 dark:hover:bg-[#1b202b] transition-colors cursor-pointer"
            >
              <div className="text-[12.5px] font-medium text-zinc-800 dark:text-zinc-200">
                {item.title}
              </div>
              <div className="text-[11px] text-zinc-400 line-clamp-2 mt-0.5">{item.prompt}</div>
            </button>
          ))}
        </div>
      </div>
    );
  },
);
