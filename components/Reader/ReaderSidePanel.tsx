"use client";

import React from "react";
import { Coffee, TrendingDown } from "lucide-react";
import LiquidGlass from "@/components/FlipReader/ui/LiquidGlass";
import MagicBento from "@/components/ui/MagicBento";
import { Speedometer } from "@/components/Speedometer/Speedometer";
import { AnimatedNumber } from "@/components/ui/animated-number";
import { formatClock, formatDuration } from "@/lib/wpmCalculator";

interface ReaderSidePanelProps {
  wpm: number;
  progress: number;
  unitLabel: string;
  currentUnit: number;
  totalUnits: number;
  wordsRemaining: number;
  msRemaining: number;
  isPaused: boolean;
  currentBreakMs: number;
  todayBreakMs: number;
  reductionPercent: number;
}

/** Same card layout as the page editor's BentoControls: controls above, title and description below. */
function BentoControls({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <>
      <div className="pe-bento-controls">{children}</div>
      <div className="mt-auto flex flex-col gap-1">
        <h3 className="m-0 text-[15px] leading-5 font-semibold tracking-[-0.01em] text-[color:var(--mb-ink)]">{title}</h3>
        <p className="m-0 line-clamp-2 text-[13px] leading-[1.45] text-[color:var(--mb-muted)]">{description}</p>
      </div>
    </>
  );
}

/**
 * The reader's controls (speed dial, progress, break timer) in a left side panel, built from the same pieces as the
 * page editor's Tools panel (LiquidGlass panel, pill header, Magic Bento cards). Desktop only (lg+); the story text
 * scrolls in the remaining area to its right (see Reader's `reserveSpeedometerColumn`).
 */
export function ReaderSidePanel({
  wpm,
  progress,
  unitLabel,
  currentUnit,
  totalUnits,
  wordsRemaining,
  msRemaining,
  isPaused,
  currentBreakMs,
  todayBreakMs,
  reductionPercent,
}: ReaderSidePanelProps) {
  return (
    <aside className="rp-panel fixed bottom-[10px] left-[10px] top-[66px] z-20 hidden lg:block" aria-label="Reading controls">
      <LiquidGlass width="100%" height="100%" radius={28} blur={4} className="rd-ied-glass">
        <div className="pe-panel">
          <div className="rd-ied-scroll">
            <div className="pe-bento rp-bento">
              <MagicBento
                columns={4}
                rowHeight={200}
                gap={12}
                radius={20}
                enableBorderGlow={false}
                enableSpotlight={false}
                spotlightRadius={300}
                clickEffect
                enableStars={false}
                particleCount={24}
                enableTilt={false}
                enableMagnetism={false}
                textAutoHide
                items={[
                  {
                    id: "rp-speed",
                    colSpan: 2,
                    content: (
                      <BentoControls title="Speed" description="Your live reading pace">
                        <div className="flex justify-center">
                          <Speedometer wpm={wpm} />
                        </div>
                      </BentoControls>
                    ),
                  },
                  {
                    id: "rp-progress",
                    colSpan: 2,
                    content: (
                      <BentoControls
                        title="Progress"
                        description={`${unitLabel} ${Math.min(currentUnit + 1, totalUnits)} / ${totalUnits}`}
                      >
                        <div className="flex flex-col gap-2">
                          <span className="font-mono text-2xl tabular-nums text-ink">{Math.round(progress * 100)}%</span>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-overlay/10">
                            <div
                              className="h-full rounded-full bg-accent-medium transition-[width] duration-150 ease-linear"
                              style={{ width: `${progress * 100}%` }}
                            />
                          </div>
                          <span className="text-[12px] text-ink-muted">
                            {wordsRemaining} words · {formatDuration(msRemaining)} left
                          </span>
                        </div>
                      </BentoControls>
                    ),
                  },
                  {
                    id: "rp-break",
                    colSpan: 2,
                    content: (
                      <BentoControls
                        title="Break"
                        description={isPaused ? "Press play to continue reading" : "Pause any time to take a break"}
                      >
                        {/* One fixed layout for both states (only the values change), so pausing never
                            mounts, resizes or animates the card in. */}
                        <div className="rp-break" data-paused={isPaused || undefined}>
                          <p className="rd-ied-h">
                            <Coffee size={14} strokeWidth={1.75} aria-hidden="true" className="rp-break-icon" />
                            {isPaused ? "On break" : "Reading"}
                          </p>
                          <div className="rp-break-clock" aria-live="off">{formatClock(isPaused ? currentBreakMs : 0)}</div>
                          <div className="rp-break-stats">
                            <div className="rp-break-stat">
                              <span>Today</span>
                              <strong>{formatClock(todayBreakMs)}</strong>
                            </div>
                            <div className="rp-break-stat" data-warn={reductionPercent >= 1 || undefined}>
                              <span>Pace</span>
                              <strong>
                                {reductionPercent >= 1 ? (
                                  <>
                                    <TrendingDown size={13} strokeWidth={2} aria-hidden="true" />
                                    -<AnimatedNumber value={reductionPercent} decimals={1} suffix="%" />
                                  </>
                                ) : (
                                  "On pace"
                                )}
                              </strong>
                            </div>
                          </div>
                        </div>
                      </BentoControls>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        </div>
      </LiquidGlass>
    </aside>
  );
}
