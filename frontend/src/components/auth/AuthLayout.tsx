import React from "react";
import { Link } from "react-router-dom";
import { Sun, Moon } from "lucide-react";
import { BrandLogo } from "../brand/BrandLogo";
import { useTheme } from "../../lib/theme";

interface AuthLayoutProps {
  children: React.ReactNode;
}

/*
 * Sign in and create account. The left page shows what ResearchMind does: a
 * plain question, and a sheet of meeting notes where the answer is marked
 * with a highlighter. The form sits on a clean sheet on the right.
 */
export const AuthLayout: React.FC<AuthLayoutProps> = ({ children }) => {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen w-full grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] bg-bg-base text-text-primary">
      {/* The left page */}
      <section
        aria-label="What ResearchMind does"
        className="relative flex flex-col px-7 sm:px-14 pt-10 pb-10 lg:pb-14 lg:margin-rule overflow-hidden"
      >
        <Link to="/login" className="flex items-center gap-2 text-text-primary no-underline w-fit">
          <BrandLogo size={30} />
          <span className="wordmark">ResearchMind</span>
        </Link>

        <div className="my-10 lg:my-auto max-w-[620px]">
          <p className="font-display text-[clamp(40px,5.4vw,68px)] leading-[0.95] text-text-primary">
            What did we decide about the sensor?
          </p>

          <article className="sheet mt-10 p-6 sm:p-8 max-w-[560px] -rotate-[0.6deg] origin-left">
            <p className="text-[12.5px] font-semibold text-text-secondary">Advisor meeting notes, 14 November</p>
            <p className="font-read text-[16.5px] leading-[1.7] text-text-primary mt-3">
              Discussed the irradiance measurement. Rahul compared three options on cost and accuracy.{" "}
              <span className="hl auth-swipe">The team agreed to use the SP Lite2 pyranometer</span>, since the reference
              cell drifts with panel temperature.{" "}
              <span className="hl auth-swipe auth-swipe-late">Budget is capped at ₹18,000, so the second unit waits until January.</span>
            </p>
          </article>

          <p className="mt-6 text-[13.5px] leading-relaxed text-text-secondary max-w-[400px]">
            Ask a question in plain words. ResearchMind answers from your team's own papers, notes and meetings, and
            marks the exact lines it used.
          </p>
        </div>
      </section>

      {/* The form, on a clean sheet */}
      <section className="relative flex items-center justify-center bg-bg-surface px-6 py-16 lg:py-10 border-t lg:border-t-0 border-border-default">
        <button
          type="button"
          onClick={toggleTheme}
          className="absolute top-5 right-5 w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer"
          aria-label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
          title={theme === "dark" ? "Light theme" : "Dark theme"}
        >
          {theme === "dark" ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
        </button>
        <div className="w-full max-w-[380px]">{children}</div>
      </section>
    </div>
  );
};
