import React, { useLayoutEffect, useRef, useState } from "react";
import { Archive, SendHorizontal } from "lucide-react";
import { MAX_MESSAGE_LENGTH } from "../../lib/validations/chat.schema";
import { encodeMentions, type MentionPerson } from "../../utils/chat-mentions";
import { MentionTextarea } from "./MentionTextarea";

interface MessageComposerProps {
  /** How the conversation is named: "#general", "design-team" or a person's name. */
  target: string;
  archived: boolean;
  typingLabel: string | null;
  /** Who can be @mentioned here. */
  people: readonly MentionPerson[];
  /** Returns a message to show when the text cannot be sent. */
  onSend: (text: string) => string | null;
  onTyping: () => void;
}

/** Write a message: Enter sends, Shift+Enter starts a new line, Markdown allowed, "@" mentions someone. */
export const MessageComposer: React.FC<MessageComposerProps> = ({ target, archived, typingLabel, people, onSend, onTyping }) => {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<MentionPerson[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the text, up to about ten lines.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const submit = () => {
    const problem = onSend(encodeMentions(text, picked));
    if (problem) {
      setError(problem);
      return;
    }
    setText("");
    setPicked([]);
    setError(null);
  };

  if (archived) {
    return (
      <div className="mx-4 mb-4 rounded-xl border border-border-subtle bg-bg-elevated px-4 py-3 text-[13px] text-text-muted flex items-center gap-2">
        <Archive className="w-4 h-4" /> {target} is archived. Messages can be read but not sent.
      </div>
    );
  }

  const nearLimit = text.length > MAX_MESSAGE_LENGTH - 400;

  return (
    <div className="px-4 pb-3">
      <div className="h-5 text-[11px] text-text-muted truncate" aria-live="polite">
        {typingLabel}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="flex items-end gap-2 rounded-xl border border-border-default bg-bg-surface px-3 py-2 focus-within:border-accent-primary/60"
      >
        <MentionTextarea
          inputRef={ref}
          value={text}
          people={people}
          onPick={(person) => setPicked((list) => [...list, person])}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={`Message ${target}`}
          aria-label={`Message ${target}`}
          onValueChange={(value) => {
            setText(value);
            if (error) setError(null);
            if (value.trim()) onTyping();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          className="w-full block resize-none bg-transparent py-1.5 text-[13px] text-text-primary placeholder:text-text-muted outline-none"
        />
        <button
          type="submit"
          disabled={!text.trim()}
          className="h-8 w-8 rounded-lg bg-accent-primary hover:bg-accent-hover text-white flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          aria-label="Send message"
        >
          <SendHorizontal className="w-4 h-4" />
        </button>
      </form>
      <div className="flex justify-between pt-1 text-[11px] text-text-muted">
        <span className={error ? "text-error" : ""} role={error ? "alert" : undefined}>
          {error ?? "Enter to send · Shift+Enter for a new line · @ to mention · Markdown works"}
        </span>
        {nearLimit && (
          <span className={text.length >= MAX_MESSAGE_LENGTH ? "text-error" : ""}>
            {text.length}/{MAX_MESSAGE_LENGTH}
          </span>
        )}
      </div>
    </div>
  );
};
