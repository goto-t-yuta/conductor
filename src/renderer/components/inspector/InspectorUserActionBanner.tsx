import React from "react";
import { Hand, MessageSquare } from "lucide-react";
import type { AgentTask } from "../../../shared/types.js";
import { formatTaskUserActionKindLabel, t, type UiLocale } from "../../../shared/i18n.js";
import type { MarkdownImageCache } from "../../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../../lib/markdown-video-cache.js";
import type { OpenLinkContextMenuRequest } from "../LinkContextMenu.js";
import { MarkdownView, type MarkdownOpenedImage } from "../MarkdownView.js";

export interface InspectorUserActionBannerProps {
  pendingUserAction: AgentTask["pendingUserAction"];
  locale: UiLocale;
  baseFilePath?: string;
  onReplyInChat: () => void;
  onOpenPreviewUrl: (url: string) => void;
  onOpenUrlNewTab: (url: string) => void;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
}

export const InspectorUserActionBanner: React.FC<InspectorUserActionBannerProps> = React.memo(
  function InspectorUserActionBanner({
    pendingUserAction,
    locale,
    baseFilePath,
    onReplyInChat,
    onOpenPreviewUrl,
    onOpenUrlNewTab,
    onLinkContextMenu,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenImage,
    imageCache,
    videoCache,
  }) {
    return (
      <div
        data-testid="inspector-user-action-banner"
        className="rounded-xl p-4 bg-orange-50/90 dark:bg-orange-500/[0.10] border border-orange-400/60 dark:border-orange-500/45 space-y-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-orange-500/18 text-orange-600 dark:text-orange-300 flex items-center justify-center shrink-0">
              <Hand className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12.5px] font-bold text-orange-800 dark:text-orange-200">
                  {t(locale, "inspector.userActionHeading")}
                </span>
                {pendingUserAction?.kind && pendingUserAction.kind !== "other" && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-orange-500/20 text-orange-800 dark:text-orange-200 border border-orange-500/35">
                    {formatTaskUserActionKindLabel(pendingUserAction.kind, locale)}
                  </span>
                )}
              </div>
              <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5">
                {pendingUserAction?.summary || t(locale, "inspector.userActionDefaultSummary")}
              </div>
            </div>
          </div>
          <button
            type="button"
            data-testid="inspector-reply-resume-btn"
            onClick={onReplyInChat}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-orange-500 hover:bg-orange-600 text-white transition-colors shrink-0 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            <span>{t(locale, "inspector.replyInChat")}</span>
          </button>
        </div>
        {pendingUserAction?.details &&
          pendingUserAction.details !== pendingUserAction.summary && (
            <div className="rounded-lg p-3 bg-white/80 dark:bg-zinc-950/50 border border-orange-500/20 text-[12.5px]">
              <MarkdownView
                content={pendingUserAction.details}
                locale={locale}
                baseFilePath={baseFilePath}
                onOpenUrl={onOpenPreviewUrl}
                onOpenUrlNewTab={onOpenUrlNewTab}
                onLinkContextMenu={onLinkContextMenu}
                onOpenMarkdownFile={onOpenMarkdownFile}
                onOpenCodeFile={onOpenCodeFile}
                onOpenImage={onOpenImage}
                imageCache={imageCache}
                videoCache={videoCache}
              />
            </div>
          )}
        {pendingUserAction?.resumeHint && (
          <div className="text-[11.5px] text-orange-800 dark:text-orange-200 bg-orange-500/10 rounded-lg px-3 py-1.5 border border-orange-500/20">
            <span className="font-semibold">{t(locale, "inspector.userActionResumeHint")}: </span>
            <span>{pendingUserAction.resumeHint}</span>
          </div>
        )}
      </div>
    );
  },
);
