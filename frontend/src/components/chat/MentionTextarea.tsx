import React, { useId, useRef, useState } from "react";
import {
  filterMentionPeople,
  insertMention,
  mentionQueryAt,
  type MentionPerson,
} from "../../utils/chat-mentions";

type TextareaProps = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange">;

interface MentionTextareaProps extends TextareaProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Who can be mentioned here (everyone who can see the conversation, not the user). */
  people: readonly MentionPerson[];
  /** A person was picked: the parent remembers the name so it becomes a mention when sent. */
  onPick: (person: MentionPerson) => void;
  /** The parent's ref to the textarea (auto-grow, focus). */
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

/**
 * A textarea with an "@" picker (Phase 7, PR 5). Typing "@" and part of a
 * name lists matching people above the box: ↑/↓ choose, Enter or Tab pick,
 * Esc closes. Other keys go to the parent's onKeyDown as usual.
 */
export const MentionTextarea: React.FC<MentionTextareaProps> = ({
  value,
  onValueChange,
  people,
  onPick,
  inputRef,
  onKeyDown,
  className,
  ...rest
}) => {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = inputRef ?? ownRef;
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** The "@" (by position) the user closed with Esc: stay closed for it. */
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const query = mentionQueryAt(value, caret);
  const matches = query && query.start !== dismissedAt ? filterMentionPeople(people, query.query) : [];
  const open = matches.length > 0;
  const current = Math.min(active, matches.length - 1);

  const syncCaret = () => setCaret(ref.current?.selectionStart ?? value.length);

  const pick = (person: MentionPerson) => {
    if (!query) return;
    const next = insertMention(value, query.start, caret, person.label);
    onValueChange(next.text);
    onPick(person);
    setCaret(next.caret);
    setActive(0);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (open && !event.nativeEvent.isComposing) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((current + step + matches.length) % matches.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(matches[current]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissedAt(query!.start);
        return;
      }
    }
    onKeyDown?.(event);
  };

  return (
    <div className="relative flex-1 min-w-0">
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="People to mention"
          className="absolute bottom-full left-0 mb-2 z-20 w-64 max-h-60 overflow-y-auto rounded-lg border border-border-default bg-bg-surface shadow-xl p-1"
        >
          {matches.map((person, index) => (
            <li
              key={person.userId}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === current}
              onMouseDown={(event) => {
                event.preventDefault(); // keep the focus in the box
                pick(person);
              }}
              onMouseEnter={() => setActive(index)}
              className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-[13px] cursor-pointer ${
                index === current ? "bg-accent-bg text-accent-primary" : "text-text-primary"
              }`}
            >
              <span className="w-6 h-6 rounded-md bg-accent-bg text-accent-primary text-[11px] font-bold flex items-center justify-center shrink-0">
                {person.label.charAt(0).toUpperCase()}
              </span>
              <span className="truncate">{person.label}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        {...rest}
        ref={ref}
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value);
          setCaret(event.target.selectionStart ?? event.target.value.length);
          setActive(0);
        }}
        onSelect={syncCaret}
        onClick={syncCaret}
        onKeyDown={handleKeyDown}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        className={className}
      />
    </div>
  );
};
