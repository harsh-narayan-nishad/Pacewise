'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

import { Search, X } from 'lucide-react';

import LiquidGlass from '@/components/FlipReader/ui/LiquidGlass';
import { Hit, MIN_QUERY, search, SearchIndex, SearchResult } from '@/lib/flipreader/search';

export interface IndexProgress {
    filled: number;
    total: number;
    done: boolean;
}

interface Props {
    index: SearchIndex | null;
    progress: IndexProgress;
    query: string;
    onQuery: (q: string) => void;
    onOpenHit: (hit: Hit) => void;
    onClose: () => void;
}

/** where the panel was dragged to (kept while the reader is open, so it reopens there) */
let savedOffset = { x: 0, y: 0 };

const EMPTY: SearchResult = { hits: [], mode: 'phrase', pagesMatched: 0, truncated: false };

/**
 * Search across the whole book. Results update while typing (debounced) and while the pages are still
 * being read, and every result opens its page. Keyboard: Up/Down move, Enter opens, Escape closes.
 */
export function SearchPanel({ index, progress, query, onQuery, onOpenHit, onClose }: Props) {
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const [debounced, setDebounced] = useState(query);
    const [sel, setSel] = useState(0);

    useEffect(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
    }, []);

    // wait for a pause in typing before searching a big book
    useEffect(() => {
        const t = setTimeout(() => setDebounced(query), 180);
        return () => clearTimeout(t);
    }, [query]);

    // re-run while pages are still being read, but only every 5 % so typing stays smooth
    const bucket = progress.done ? 'done' : Math.floor((progress.filled / Math.max(1, progress.total)) * 20);

    const result = useMemo(
        () => (index ? search(index, debounced) : EMPTY),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [index, debounced, bucket]
    );

    useEffect(() => setSel(0), [result]);

    useEffect(() => {
        listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [sel, result]);

    const typed = query.trim().length >= MIN_QUERY;
    const reading = !progress.done;

    let status: string;
    if (!typed) status = reading ? `Reading pages… ${progress.filled}/${progress.total}` : 'Type at least 2 letters. The whole book is searched.';
    else if (result.hits.length === 0) status = reading ? `No matches yet. Still reading pages… ${progress.filled}/${progress.total}` : 'No matches.';
    else {
        const n = result.truncated ? `${result.hits.length}+` : String(result.hits.length);
        status = `${n} result${result.hits.length === 1 ? '' : 's'} on ${result.pagesMatched} page${result.pagesMatched === 1 ? '' : 's'}`;
        if (result.mode === 'words') status += ' (pages containing all the words)';
        if (reading) status += ` · reading ${progress.filled}/${progress.total}`;
    }

    const open = (hit: Hit | undefined) => hit && onOpenHit(hit);

    // Up / Down choose a result and Enter opens it, wherever the focus is (the input, a result, or the page
    // after a click), before the reader can use those keys to turn pages
    const keysRef = useRef({ hits: result.hits, sel, open });
    keysRef.current = { hits: result.hits, sel, open };
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            const inPanel = !!t && !!rootRef.current?.contains(t);
            // typing somewhere else (another field) keeps its own keys
            if (!inPanel && t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
            // Enter on a focused button in the panel (Clear) does what the button says
            if (e.key === 'Enter' && inPanel && t?.tagName === 'BUTTON') return;
            const { hits, sel: cur, open: go } = keysRef.current;
            if (!hits.length) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (e.key === 'ArrowDown') setSel(Math.min(hits.length - 1, cur + 1));
            else if (e.key === 'ArrowUp') setSel(Math.max(0, cur - 1));
            else if (!e.repeat) {
                const li = listRef.current?.querySelector<HTMLElement>(`#rd-hit-${cur}`);
                if (li) li.click(); // the same as clicking the chosen result
                else go(hits[cur]);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
        }
    };

    // a click anywhere outside the panel closes it (the Search button at the top right opens / closes it itself)
    const rootRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    useEffect(() => {
        const onDown = (e: PointerEvent) => {
            const t = e.target as Element | null;
            if (!t || rootRef.current?.contains(t) || t.closest('.rd-corner-top')) return;
            closeRef.current();
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, []);

    // drag the panel anywhere: by its grabber or any empty part of it (not the field, buttons or results)
    const [offset, setOffset] = useState(savedOffset);
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef<{ id: number; x: number; y: number; ox: number; oy: number; box: DOMRect; area: DOMRect } | null>(null);
    const onDragStart = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        const t = e.target as HTMLElement;
        if (t.closest('input, button, .rd-results, a')) return;
        const root = rootRef.current;
        const area = (root?.offsetParent as HTMLElement | null)?.getBoundingClientRect();
        if (!root || !area) return;
        e.preventDefault();
        dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, box: root.getBoundingClientRect(), area };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDragging(true);
    };
    const onDragMove = (e: React.PointerEvent) => {
        const d = dragRef.current;
        if (!d || d.id !== e.pointerId) return;
        // keep it on screen: at least 48px of the panel stays inside the reader
        const keep = 48;
        const dx = Math.max(d.area.left - d.box.right + keep, Math.min(d.area.right - d.box.left - keep, e.clientX - d.x));
        const dy = Math.max(d.area.top - d.box.top, Math.min(d.area.bottom - d.box.top - keep, e.clientY - d.y));
        const next = { x: d.ox + dx, y: d.oy + dy };
        savedOffset = next;
        setOffset(next);
    };
    const onDragEnd = (e: React.PointerEvent) => {
        if (dragRef.current?.id !== e.pointerId) return;
        dragRef.current = null;
        setDragging(false);
    };

    return (
        <div
            ref={rootRef}
            className="rd-search"
            role="search"
            aria-label="Search in book"
            data-dragging={dragging || undefined}
            style={offset.x || offset.y ? { transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` } : undefined}
            onPointerDown={onDragStart}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            onDoubleClick={(e) => {
                // double-click the grabber: back to the top centre
                if (!(e.target as HTMLElement).closest('.rd-search-grab')) return;
                savedOffset = { x: 0, y: 0 };
                setOffset(savedOffset);
            }}
        >
          <LiquidGlass width="100%" height="auto" radius={26} blur={6}>
           <div className="rd-search-body">
            <span className="rd-search-grab" aria-hidden="true" title="Drag to move · double-click to put back" />
            <div className="rd-search-row">
              <div className="rd-search-field">
                <Search className="rd-search-icon" size={17} strokeWidth={2} aria-hidden="true" />
                <input
                    ref={inputRef}
                    type="text"
                    name="text"
                    className="rd-search-input"
                    placeholder="Search in book"
                    autoComplete="off"
                    spellCheck={false}
                    enterKeyHint="search"
                    role="combobox"
                    aria-label="Search in book"
                    aria-expanded={result.hits.length > 0}
                    aria-controls="rd-results"
                    aria-activedescendant={result.hits.length ? `rd-hit-${sel}` : undefined}
                    value={query}
                    onChange={(e) => onQuery(e.target.value)}
                    onKeyDown={onKeyDown}
                />
                {query && (
                    <button
                        type="button"
                        className="rd-search-clear"
                        onClick={() => {
                            onQuery('');
                            inputRef.current?.focus();
                        }}
                        aria-label="Clear search"
                        title="Clear"
                    >
                        <X size={11} strokeWidth={3} aria-hidden="true" />
                    </button>
                )}
              </div>
                {/* no close button here: Esc, or the Search button at the top right, closes it */}
            </div>

            <p className="rd-search-status" aria-live="polite">
                {status}
            </p>

            {result.hits.length > 0 && (
                <ul ref={listRef} id="rd-results" className="rd-results" role="listbox" aria-label="Search results">
                    {result.hits.map((hit, i) => (
                        <li
                            key={`${hit.page}-${hit.occurrence}-${i}`}
                            id={`rd-hit-${i}`}
                            role="option"
                            aria-selected={i === sel}
                            data-page={hit.page + 1}
                            data-occurrence={hit.occurrence}
                            className="rd-result"
                            onMouseMove={() => i !== sel && setSel(i)}
                            onClick={() => open(hit)}
                        >
                            <span className="rd-result-page" aria-label={`Page ${hit.page + 1}`}>
                                {hit.page + 1}
                            </span>
                            <span className="rd-result-text">
                                {hit.headCut && '… '}
                                {hit.before}
                                <mark>{hit.match}</mark>
                                {hit.after}
                                {hit.tailCut && ' …'}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {result.hits.length > 0 && (
                <p className="rd-search-keys" aria-hidden="true">
                    <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
                    <span><kbd>↩</kbd> open</span>
                    <span><kbd>esc</kbd> close</span>
                </p>
            )}
           </div>
          </LiquidGlass>
        </div>
    );
}
