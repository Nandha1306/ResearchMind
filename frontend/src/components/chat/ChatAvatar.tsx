import React from "react";

/** The four highlighters; a person keeps the same one everywhere in Team Chat. */
const COLOURS = ["bg-hl-yellow", "bg-hl-blue", "bg-hl-green", "bg-hl-pink"] as const;

const colourOf = (seed: string) => {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return COLOURS[Math.abs(hash) % COLOURS.length];
};

const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
    .toUpperCase();
};

interface ChatAvatarProps {
  name: string;
  /** Picks the highlighter colour (the user id, so it follows the person, not the name). */
  seed?: string | null;
  /** Diameter in px. */
  size?: number;
  /** Draws the green online dot. */
  online?: boolean;
  className?: string;
}

/** A round initials avatar on a highlighter colour (notebook design), with an optional online dot. */
export const ChatAvatar: React.FC<ChatAvatarProps> = ({ name, seed, size = 36, online, className = "" }) => {
  const dot = Math.max(9, Math.round(size * 0.3));
  return (
    <span
      aria-hidden="true"
      className={`relative shrink-0 rounded-full grid place-items-center font-bold text-on-hl select-none tracking-[0.02em] ${colourOf(
        seed || name
      )} ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.34)) }}
    >
      {initialsOf(name)}
      {online && (
        <span
          className="absolute -right-0.5 -bottom-0.5 rounded-full bg-success border-2 border-bg-surface"
          style={{ width: dot, height: dot }}
        />
      )}
    </span>
  );
};
