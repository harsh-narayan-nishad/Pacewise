"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Circle, Flag } from "lucide-react";
import AnimatedList, { type AnimatedListEntry } from "@/components/ui/AnimatedList";
import { StoryQuestion } from "@/types";
import FlipGlass from "@/components/FlipReader/ui/LiquidGlass";
import { formatDuration } from "@/lib/wpmCalculator";
import { cn } from "@/lib/utils";

export type QuestionStatus = "unanswered" | "completed" | "skipped";

interface Props {
  questions: StoryQuestion[];
  current: number;
  statuses: QuestionStatus[];
  /** Question indexes the person marked to review later. */
  marked: ReadonlySet<number>;
  /** When the test began (ms since epoch), for the live total-time readout. */
  startedAt: number | null;
  onSelect: (index: number) => void;
  /** Where to render the filter buttons (the page's fixed bottom bar); rendered in place when not given. */
  filterSlot?: HTMLElement | null;
}

// Re-skins the list with this app's own tokens, so it follows the dark / light / sepia theme.
const THEME_VARS = {
  "--al-frame": "transparent",
  "--al-frame-edge": "transparent",
  "--al-frame-highlight": "transparent",
  "--al-frame-shadow": "none",
  "--al-tile": "rgb(var(--canvas))",
  "--al-tile-edge": "rgb(var(--overlay) / 0.1)",
  "--al-tile-highlight": "transparent",
  "--al-tile-shadow": "none",
  "--al-well": "rgb(var(--overlay) / 0.08)",
  "--al-ink": "rgb(var(--ink))",
  "--al-muted": "rgb(var(--ink-muted))",
  "--al-thumb": "rgb(var(--overlay) / 0.18)",
  "--al-ring": "rgb(var(--ink) / 0.16)",
  "--al-ring-fill": "transparent",
  "--al-hover": "none",
  "--al-press": "none",
  "--al-active": "none",
} as React.CSSProperties;

type Filter = "completed" | "marked" | "notCompleted";

const FILTERS: { id: Filter; label: string; Icon: typeof Check }[] = [
  { id: "completed", label: "Completed", Icon: Check },
  { id: "marked", label: "Marked for review", Icon: Flag },
  { id: "notCompleted", label: "Not completed", Icon: Circle },
];

function statusLabel(status: QuestionStatus, marked: boolean): string {
  if (marked) return "Marked for review";
  if (status === "completed") return "Completed";
  if (status === "skipped") return "Skipped";
  return "Not answered";
}

/** Right-hand panel of the quiz: how many are completed, which are marked for review, and a Done button. */
export function QuestionTracker({ questions, current, statuses, marked, startedAt, onSelect, filterSlot }: Props) {
  const [filter, setFilter] = useState<Filter | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0;
  const completed = statuses.filter((s) => s === "completed").length;
  const counts: Record<Filter, number> = {
    completed,
    marked: marked.size,
    notCompleted: statuses.filter((s) => s !== "completed").length,
  };

  const matches = (i: number) =>
    filter === null ||
    (filter === "completed" && statuses[i] === "completed") ||
    (filter === "marked" && marked.has(i)) ||
    (filter === "notCompleted" && statuses[i] !== "completed");

  /** Indexes (into `questions`) currently shown, so a click on a filtered row still jumps to the right question. */
  const visible = useMemo(
    () => questions.map((_, i) => i).filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questions, statuses, marked, filter]
  );

  const items = useMemo<AnimatedListEntry[]>(
    () =>
      visible.map((i) => {
        const isMarked = marked.has(i);
        const done = statuses[i] === "completed";
        const lead =
          i === current ? (
            <span className="grid h-full w-full place-items-center bg-ink text-sm font-medium text-canvas">{i + 1}</span>
          ) : isMarked ? (
            <Flag className="h-4 w-4 text-accent-fast" />
          ) : done ? (
            <Check className="h-4 w-4 text-accent-medium" />
          ) : (
            <span className="text-sm text-ink-muted">{i + 1}</span>
          );
        return { id: i, icon: lead, title: questions[i].question, meta: statusLabel(statuses[i], isMarked) };
      }),
    [visible, questions, statuses, marked, current]
  );

  const filters = (
        <div className="qt-glass flex items-center justify-center gap-2.5" role="group" aria-label="Filter questions">
          {FILTERS.filter((f) => f.id === "completed").map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="rd-corner qt-corner"
              data-on={filter === id}
              aria-pressed={filter === id}
              onClick={() => setFilter(filter === id ? null : id)}
              title={`${label} (${counts[id]})`}
              aria-label={`${label}, ${counts[id]}`}
            >
              <span className="rd-corner-lg" aria-hidden="true">
                <FlipGlass width="100%" height="100%" radius={26} blur={4} />
              </span>
              <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
              <span className="qt-filter-count" aria-hidden="true">{counts[id]}</span>
            </button>
          ))}
          <div className="rd-corner-pill qt-corner-pill" role="group" aria-label="Marked for review and not completed">
            <span className="rd-corner-lg" aria-hidden="true">
              <FlipGlass width="100%" height="100%" radius={26} blur={4} />
            </span>
            {FILTERS.filter((f) => f.id !== "completed").map(({ id, label, Icon }, i) => (
              <React.Fragment key={id}>
                {i > 0 && <span className="rd-corner-sep" aria-hidden="true" />}
                <button
                  type="button"
                  className="rd-corner-in qt-corner"
                  data-on={filter === id}
                  aria-pressed={filter === id}
                  onClick={() => setFilter(filter === id ? null : id)}
                  title={`${label} (${counts[id]})`}
                  aria-label={`${label}, ${counts[id]}`}
                >
                  <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span className="qt-filter-count" aria-hidden="true">{counts[id]}</span>
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>
  );

  return (
    <aside aria-label="Question tracker" className="relative isolate rounded-[28px] p-4 sm:p-8 lg:sticky lg:top-24 lg:min-h-[calc(100dvh-6rem-84px)]">
      {/* The flip book bar's background: the same liquid glass (radius 28, blur 4) in the flip book's glass colours. */}
      <span className="qt-glass rd-corner-lg" aria-hidden="true">
        <FlipGlass width="100%" height="100%" radius={28} blur={4} />
      </span>
      <h2 className="font-display text-2xl leading-tight sm:text-3xl tracking-[-0.03em] text-ink">Your progress</h2>

      {/* Progress, in the style of the macOS volume HUD: a glass card with a title, a track with end icons, and tick dots. */}
      <div className="relative mt-4 overflow-hidden rounded-[22px] border border-overlay/10 bg-transparent px-4 py-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[15px] font-medium text-ink">
            {completed} of {questions.length} completed
          </span>
          <span className="flex items-baseline gap-3">
            {marked.size > 0 && <span className="text-xs text-ink-muted">{marked.size} marked for review</span>}
            <span className="font-mono text-[15px] tabular-nums text-ink" aria-label="Test time" aria-live="off">{formatDuration(elapsed)}</span>
          </span>
        </div>
        <div className="mt-3 flex items-center gap-3 text-ink-muted">
          <Circle className="h-3.5 w-3.5 shrink-0" />
          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-overlay/20" role="progressbar" aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={completed} aria-label="Questions completed">
            <div className="h-full rounded-full bg-ink/80 transition-all duration-300" style={{ width: `${questions.length ? (completed / questions.length) * 100 : 0}%` }} />
          </div>
          <Check className="h-3.5 w-3.5 shrink-0" />
        </div>
        <div aria-hidden className="mt-2 flex justify-between px-[1.6rem]">
          {Array.from({ length: 16 }, (_, i) => (
            <span key={i} className="h-[3px] w-[3px] rounded-full bg-ink-faint" />
          ))}
        </div>
      </div>

      <div className="mt-5">
        <AnimatedList
          items={items}
          onItemSelect={(_, index) => onSelect(index)}
          animation="pop"
          theme="dark"
          width="100%"
          maxHeight={360}
          radius={16}
          gap={8}
          stagger={0.04}
          fadeSize={40}
          frame={false}
          showGradients
          displayScrollbar
          selectOnHover
          enableArrowNavigation
          loop={false}
          animateOnce
          initialSelectedIndex={-1}
          selectedIndex={visible.indexOf(current)}
          style={THEME_VARS}
        />
      </div>

      {/* Filters in the flip book's top-right corner style: Completed alone as a round glass button (like Search),
          Marked for review and Not completed together in one glass capsule (like Full screen / Open files / Hide). */}
      {filterSlot ? createPortal(filters, filterSlot) : <div className="mt-6">{filters}</div>}
    </aside>
  );
}
