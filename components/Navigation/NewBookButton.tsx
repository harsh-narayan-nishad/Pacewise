"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { BookPlus } from "lucide-react";
import { setPendingFiles } from "@/lib/flipreader/handoff";

/** A4 page at about 150 dpi: the same page size the editor's "Book" button makes. */
const PAGE_W = 1240;
const PAGE_H = 1754;
const TITLE = "Untitled book";

/** One blank white page as a PNG file. */
async function blankPageFile(): Promise<File> {
  const c = document.createElement("canvas");
  c.width = PAGE_W;
  c.height = PAGE_H;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  }
  const blob: Blob = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the page."))), "image/png"));
  return new File([blob], `${TITLE}.png`, { type: "image/png", lastModified: Date.now() });
}

/**
 * Navbar button: opens the flip book straight on a new, empty book (one blank page, with its front and back cover).
 * The blank page is a document page, so it can be written on right away (page preview → Edit page, or "+").
 */
export function NewBookButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const file = await blankPageFile();
      setPendingFiles([file], [{ html: "<p></p>", title: TITLE }]);
      router.push("/flipbook");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={() => void open()}
      disabled={busy}
      aria-label="New book"
      title="New book (opens the flip book with an empty book)"
      className="relative flex h-9 w-9 items-center justify-center rounded-full bg-overlay/[0.08] text-ink-muted transition-colors hover:bg-overlay/[0.14] hover:text-ink active:scale-95 disabled:opacity-60"
    >
      <BookPlus className="h-4 w-4" />
    </button>
  );
}
