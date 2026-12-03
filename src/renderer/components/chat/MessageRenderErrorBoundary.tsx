import React from "react";

interface MessageRenderErrorBoundaryProps {
  resetKey: string;
  fallbackText: string;
  children: React.ReactNode;
}

interface MessageRenderErrorBoundaryState {
  hasError: boolean;
}

export class MessageRenderErrorBoundary extends React.Component<
  MessageRenderErrorBoundaryProps,
  MessageRenderErrorBoundaryState
> {
  public state: MessageRenderErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): MessageRenderErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidUpdate(prevProps: MessageRenderErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          data-testid="message-markdown-fallback"
          className="text-[14px] leading-[1.65] whitespace-pre-wrap break-words select-text"
        >
          {this.props.fallbackText}
        </div>
      );
    }
    return this.props.children;
  }
}
