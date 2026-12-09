# ResearchMind UI: the notebook design

The frontend looks like a research notebook: tracing paper, sheets laid on top, blue-black ink, a red margin line, and one bold device, the **highlighter**. Every screen uses the same tokens and controls, defined once in `frontend/src/index.css`. The concept it came from is `recreated-ui/notebook/` (gitignored, standalone HTML).

There are two themes: **light** (paper, the default) and **dark** (the same notebook at night: ink-blue paper, cream ink, the same highlighters). Every class below works in both, so never hard-code a colour.

## Colour tokens (Tailwind classes)

| Use | Class | Light | Dark |
|---|---|---|---|
| App background (tracing paper) | `bg-bg-base` (`bg-paper`) | #EDEFEA | #121826 |
| Cards, panels, dialogs (a sheet) | `bg-bg-surface` (`bg-sheet`) | #FBFBF8 | #1A2132 |
| Inputs, wells, hover fill | `bg-bg-elevated` | #F4F5F1 | #222B3E |
| Primary text (ink) | `text-text-primary` | #1B2640 | #ECE7DA |
| Secondary text | `text-text-secondary` | #414B60 | #C4C0B4 |
| Tertiary text (graphite) | `text-text-muted` | #5C6473 | #959BA8 |
| Hairlines | `border-border-default`, `border-border-subtle` | | |
| Control outlines | `border-border-strong` | | |
| Primary action background | `bg-accent-primary` + `text-on-accent` | ink / cream | cream / ink-blue |
| "You are here" wash | `bg-accent-bg` | yellow highlighter wash | |
| Danger, the margin line | `text-error`, `bg-error/10`, `border-error`, `bg-margin` | | |
| Status text | `text-success`, `text-warning`, `text-info`, `text-error` | | |
| Dialog and drawer backdrop | `bg-scrim` | | |

`text-accent-primary` is ink, not a brand colour. Use `text-on-accent` (never `text-white`) on `bg-accent-primary`.

## The highlighter: one meaning per colour

| Colour | Means | Classes |
|---|---|---|
| Yellow | evidence, sources, citations, the current place | `hl`, `tag tag-yellow`, `bg-hl-yellow` |
| Pink | waiting on you: approvals, mentions of you, high priority, overdue | `hl hl-pink`, `tag tag-pink`, `bg-hl-pink` |
| Blue | in progress, processing, reading, running | `hl hl-blue`, `tag tag-blue`, `bg-hl-blue` |
| Green | done, indexed, approved, ready | `hl hl-green`, `tag tag-green`, `bg-hl-green` |

- Text on a highlighter is always `text-on-hl` (ink in both themes). The `hl` and `tag` utilities set it.
- `hl` draws a stroke behind a run of text (it wraps line by line). Use it sparingly: the current nav item, a cited sentence, a key phrase.
- `tag` is a status word: `tag tag-green` reads "Done", `tag tag-blue` reads "Processing", `tag tag-plain` is a neutral outline (for example a priority of Medium), and `tag tag-red` is a red outline for a failure.
- Never use a highlighter colour just to decorate. If something has no status, leave it ink on paper.

## Type

- **Archivo** (`font-sans`, the default) for interface text. Body text is 15px, small text 13.5px and labels 12px. Avoid going below 12px.
- **Condensed display**: `page-title` (the page's big title), `section-title` (21px, for section headings), `font-display` (any condensed ink heading), `font-display-section`, and `wordmark`.
- **Literata** (`font-read`) for reading text: page ledes (`page-lede`), AI answers, notes, document excerpts and task card bodies. Add `prose-read` to `MathMarkdown` for answer-length markdown.
- Use sentence case everywhere ("New task", not "New Task"), with no uppercase tracking labels. Section labels are small graphite text: `text-[12px] font-medium text-text-muted`.

## Shapes

- Paper things (cards, panels, dialogs, menus) use the `sheet` utility: sheet background, hairline border, 3px corners and a soft paper shadow. The `rounded-xl` and `rounded-2xl` classes are remapped to 4px, so older cards already look like paper.
- Things you press use `rounded-lg` (7px). Avatars and dots use `rounded-full`.
- No gradients, glows or glass. Shadows: `shadow-sheet` only.

## Controls

| Control | Classes |
|---|---|
| Primary button | `btn-ink` (add `btn-sm` for small) |
| Secondary button | `btn-quiet` |
| Destructive button | `btn-danger` |
| Text field, textarea, select | `input-paper` plus your own padding and height (for example `h-10 px-3`) |
| Field label | `label-paper` |
| Inline link | `link-ink` |
| Icon button | `w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06]` |
| Citation marker | `cite` |

Focus is a 2px ink outline (global `:focus-visible`), and fields draw a yellow highlighter ring when focused.

## Layout of a page

```tsx
<div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
  <header className="flex items-end justify-between gap-6 flex-wrap mb-8">
    <div>
      <h1 className="page-title">Tasks</h1>
      <p className="page-lede mt-3">One or two plain sentences saying what this page is for.</p>
    </div>
    <div className="flex gap-2.5"><button className="btn-ink">…</button></div>
  </header>
  …sections: <h2 className="section-title">…</h2>, content on `sheet`s…
</div>
```

- Pages scroll inside the app frame. Full-height tools (Team Chat, AI Agent) keep their own height rules.
- Lists on paper are rows separated by hairlines (`divide-y divide-border-default`), not boxed cards in boxes.
- Avatars are circles with initials on a highlighter colour.

## Devices to reuse

- **Index cards** (tasks): `sheet` with the title above a red rule (`border-b border-margin/70`), body in `font-read`, then a meta row (priority tag, due date, avatar).
- **The margin line**: the sidebar's right edge (`margin-rule`) and a blockquote's left edge. It is the only decorative use of red.
- **Citations**: `cite` chips in answers; cited text gets `hl`.

## Rules

- Restyle; don't change behaviour, copy meaning, routes, ARIA or test-visible text without a reason.
- Real data only: don't add sample numbers or features that don't exist.
- Check both themes, and keep text contrast at 4.5:1 or above.
