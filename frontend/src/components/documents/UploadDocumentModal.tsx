import React, { useState, useRef } from "react";
import { X, Upload, AlertCircle, Loader2 } from "lucide-react";
import { FileTypeGlyph } from "./DocumentCard";
import { formatFileSize } from "../../utils/fileUtils";

interface UploadDocumentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUpload: (file: File) => Promise<void>;
  isUploading: boolean;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB in bytes
const ALLOWED_EXTENSIONS = ["pdf", "docx"];

export const UploadDocumentModal: React.FC<UploadDocumentModalProps> = ({
  isOpen,
  onClose,
  onUpload,
  isUploading,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !isUploading) {
        setSelectedFile(null);
        setErrorMsg(null);
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isUploading, onClose]);

  if (!isOpen) return null;

  const validateFile = (file: File): boolean => {
    setErrorMsg(null);
    const ext = file.name.split(".").pop()?.toLowerCase();

    if (!ext || !ALLOWED_EXTENSIONS.includes(ext)) {
      setErrorMsg("Only PDF and DOCX files are supported.");
      return false;
    }

    if (file.size > MAX_FILE_SIZE) {
      setErrorMsg("File size must be 10 MB or smaller.");
      return false;
    }

    return true;
  };

  const handleFileSelect = (file: File) => {
    if (validateFile(file)) {
      setSelectedFile(file);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileSelect(e.dataTransfer.files[0]);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFileSelect(e.target.files[0]);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || isUploading) return;

    try {
      await onUpload(selectedFile);
      setSelectedFile(null);
      setErrorMsg(null);
      onClose();
    } catch (err: any) {
      const message =
        err.response?.data?.message || err.message || "Failed to upload document.";
      setErrorMsg(message);
    }
  };

  const handleModalClose = () => {
    if (!isUploading) {
      setSelectedFile(null);
      setErrorMsg(null);
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-document-modal-title"
      className="fixed inset-0 bg-scrim z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={handleModalClose}
    >
      <div
        className="sheet w-full max-w-lg overflow-hidden animate-in zoom-in-95 duration-200 relative text-text-primary"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default">
          <div>
            <h2 id="upload-document-modal-title" className="section-title">Upload document</h2>
            <p className="text-[13.5px] text-text-muted mt-1">
              Add a PDF or Word file. It becomes searchable once it has been read and indexed.
            </p>
          </div>
          <button
            type="button"
            onClick={handleModalClose}
            disabled={isUploading}
            className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            title="Close"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Content Form */}
        <form onSubmit={handleFormSubmit} className="px-6 py-5 space-y-4">
          {/* Dropzone */}
          {!selectedFile ? (
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border-[1.5px] border-dashed rounded-[3px] px-6 py-8 text-center flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors ${
                isDragOver
                  ? "border-text-primary bg-accent-bg"
                  : "border-border-strong hover:border-text-secondary bg-bg-elevated"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx"
                onChange={handleInputChange}
                className="hidden"
              />

              <Upload className="w-7 h-7 text-text-secondary" aria-hidden="true" />

              <div className="space-y-1">
                <p className="text-[15px] font-semibold text-text-primary">
                  Drop a file here or <span className="link-ink">browse files</span>
                </p>
                <p className="text-[12px] text-text-muted">
                  PDF or DOCX, up to 10 MB
                </p>
              </div>
            </div>
          ) : (
            /* Selected File Preview Box */
            <div className="bg-bg-elevated border border-border-default rounded-[3px] p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <FileTypeGlyph fileType={selectedFile.name.toLowerCase().endsWith(".docx") ? "docx" : "pdf"} />

                <div className="min-w-0">
                  <span className="block font-read text-[15px] font-medium text-text-primary truncate">
                    {selectedFile.name}
                  </span>
                  <span className="block text-[12px] text-text-muted mt-0.5">
                    {formatFileSize(selectedFile.size)} · {selectedFile.name.split(".").pop()?.toUpperCase()}
                  </span>
                </div>
              </div>

              {!isUploading && (
                <button
                  type="button"
                  onClick={() => setSelectedFile(null)}
                  className="w-8 h-8 grid place-items-center rounded-lg text-text-secondary hover:text-error hover:bg-error/10 transition-colors cursor-pointer shrink-0"
                  title="Remove file"
                  aria-label="Remove file"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {/* Validation or API Error Banner */}
          {errorMsg && (
            <div role="alert" className="px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 text-error text-[13.5px] flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer Action Buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleModalClose}
              disabled={isUploading}
              className="btn-quiet"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={!selectedFile || isUploading}
              className="btn-ink"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Uploading...</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  <span>Upload document</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
