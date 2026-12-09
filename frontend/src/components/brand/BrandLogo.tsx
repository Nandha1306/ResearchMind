import React from "react";

interface BrandLogoProps {
  /** Width and height in pixels. */
  size?: number;
  /** Alternative text: leave empty when the name "ResearchMind" is shown next to the logo. */
  alt?: string;
  className?: string;
}

/** The ResearchMind logo ("Folded R": an R whose leg is the folded corner of a page). public/logo.svg */
export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 32, alt = "", className = "" }) => (
  <img
    src="/logo.svg"
    width={size}
    height={size}
    alt={alt}
    aria-hidden={alt ? undefined : true}
    draggable={false}
    className={`shrink-0 select-none rounded-[14%] dark:outline dark:outline-1 dark:outline-border-strong ${className}`}
  />
);
