"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface Props {
  /** The quiz's own buttons (Prev / Skip / Next), on the left under the question. */
  children: React.ReactNode;
  /** Receives the right-hand slot, where the QuestionTracker puts its filter buttons. */
  filterSlotRef: (el: HTMLDivElement | null) => void;
}

/**
 * The quiz's bottom bar, fixed to the bottom of the screen and laid out on the same grid as the page (question on
 * the left, tracker on the right), so the buttons always stay in the same place. Rendered into <body> so that no
 * transformed / blurred ancestor turns `position: fixed` into "fixed to that ancestor".
 */
export function QuizBottomBar({ children, filterSlotRef }: Props) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <div className="qt-glass pointer-events-none fixed inset-x-0 bottom-0 z-30 pb-[calc(20px+env(safe-area-inset-bottom,0px))]">
      <div className="mx-auto grid max-w-6xl gap-3 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-10">
        <div className="pointer-events-auto order-2 flex items-center justify-between gap-3 sm:px-10 lg:order-1">{children}</div>
        <div ref={filterSlotRef} className="pointer-events-auto order-1 flex justify-center lg:order-2" />
      </div>
    </div>,
    document.body
  );
}
