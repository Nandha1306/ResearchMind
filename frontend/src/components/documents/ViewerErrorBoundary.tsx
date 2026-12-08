import React from "react";
import { AlertCircle } from "lucide-react";

interface ViewerErrorBoundaryProps {
  /** The document's name, shown in the message. */
  name: string;
  onClose: () => void;
  children: React.ReactNode;
}

interface ViewerErrorBoundaryState {
  failed: boolean;
}

/**
 * Catches a crash of a document viewer (or of loading its code) so it shows a
 * message instead of blanking the whole page. Remount it per document (key)
 * so the next document gets a fresh try.
 */
export class ViewerErrorBoundary extends React.Component<ViewerErrorBoundaryProps, ViewerErrorBoundaryState> {
  state: ViewerErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ViewerErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error("Document viewer failed:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={`Could not open ${this.props.name}`}
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim backdrop-blur-sm p-4"
      >
        <div className="sheet p-8 max-w-md text-center space-y-4 text-text-primary">
          <AlertCircle className="w-8 h-8 text-error mx-auto" aria-hidden="true" />
          <div>
            <h3 className="section-title">This document could not be opened</h3>
            <p className="text-[13.5px] text-text-secondary mt-1.5 break-words">
              Something went wrong while showing {this.props.name}. Reload the page and try again.
            </p>
          </div>
          <button
            onClick={this.props.onClose}
            className="btn-quiet"
          >
            Close
          </button>
        </div>
      </div>
    );
  }
}
