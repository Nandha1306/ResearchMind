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
        className="fixed inset-0 z-50 flex items-center justify-center bg-[#050505]/90 backdrop-blur-md p-4"
      >
        <div className="bg-[#111111] border border-red-500/20 rounded-xl p-8 max-w-md text-center space-y-4 shadow-xl">
          <div className="w-12 h-12 rounded-full bg-red-500/10 text-red-400 border border-red-500/20 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">This document could not be opened</h3>
            <p className="text-xs text-[#8B8B8F] mt-1 break-words">
              Something went wrong while showing {this.props.name}. Reload the page and try again.
            </p>
          </div>
          <button
            onClick={this.props.onClose}
            className="px-4 py-2 bg-[#1E1E1E] hover:bg-[#2A2A2A] text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    );
  }
}
