"use client";

import { LockKeyhole } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import {
  editableInlines,
  formatContractValue,
  splitInlines,
  toggleBold,
  type ContractFieldKey,
  type ContractKind,
  type ContractLanguage,
  type ContractValues,
  type Inline,
} from "@/src/lib/contracts";
import { cn } from "@/src/lib/utils";

/** What every run of text on the sheet shares. */
export type SheetContext = {
  kind: ContractKind;
  values: ContractValues;
  language: ContractLanguage;
  readOnly: boolean;
  onGapClick?: (field: ContractFieldKey) => void;
  /** Tells the toolbar whose selection its Bold button is about. */
  onActive: (toggle: () => void) => void;
};

type InlineEditorProps = {
  sheet: SheetContext;
  inlines: Inline[];
  /** Where on the sheet this is, for the accessible names. */
  place: string;
  onChange: (inlines: Inline[]) => void;
  /** Enter: this text keeps the first part, a new one below it starts with the second. */
  onSplit?: (before: Inline[], after: Inline[]) => void;
  /** Backspace in an empty text. */
  onRemove?: () => void;
  autoFocus?: boolean;
  className?: string;
};

/** One run of text: typed parts, with the locked values and the missing details between them. */
export function InlineEditor({
  sheet,
  inlines,
  place,
  onChange,
  onSplit,
  onRemove,
  autoFocus,
  className,
}: InlineEditorProps) {
  const t = useTranslations("Contracts");
  const { values, language, readOnly, onGapClick, onActive } = sheet;
  const items = readOnly ? inlines : editableInlines(inlines);
  const only = items.length === 1;

  return (
    <span className={cn("[overflow-wrap:anywhere]", className)}>
      {items.map((item, index) => {
        if (item.type === "value") {
          return (
            <span
              key={index}
              title={readOnly ? undefined : t("sheet.locked", { kind: sheet.kind })}
              className={cn(
                "font-semibold",
                !readOnly &&
                  "mx-0.5 inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-secondary px-1.5",
              )}
            >
              {readOnly ? null : (
                <LockKeyhole className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              {formatContractValue(item.key, values, language)}
              {readOnly ? null : (
                <span className="sr-only">({t("sheet.locked", { kind: sheet.kind })})</span>
              )}
            </span>
          );
        }
        if (item.type === "gap") {
          return (
            <button
              key={index}
              type="button"
              disabled={!onGapClick}
              onClick={() => onGapClick?.(item.field)}
              className="mx-0.5 rounded-[var(--radius-sm)] border border-dashed border-warning px-1.5 text-left text-warning underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("sheet.gap", { field: t(`fields.${item.field}`) })}
            </button>
          );
        }
        if (readOnly) {
          return (
            <span key={index} className={item.bold ? "font-semibold" : undefined}>
              {item.text}
            </span>
          );
        }
        const number = items.slice(0, index + 1).filter(({ type }) => type === "text").length;
        return (
          <EditableText
            key={index}
            value={item.text}
            bold={Boolean(item.bold)}
            label={only ? place : t("sheet.textOf", { place, number })}
            autoFocus={autoFocus && index === 0}
            onActive={onActive}
            onChange={(text) =>
              onChange(items.map((other, at) => (at === index ? { ...item, text } : other)))
            }
            onBold={(start, end) => onChange(toggleBold(items, index, start, end))}
            onEnter={onSplit ? (at) => onSplit(...splitInlines(items, index, at)) : undefined}
            onBackspaceEmpty={only ? onRemove : undefined}
          />
        );
      })}
    </span>
  );
}

function EditableText({
  value,
  bold,
  label,
  autoFocus,
  onActive,
  onChange,
  onBold,
  onEnter,
  onBackspaceEmpty,
}: {
  value: string;
  bold: boolean;
  label: string;
  autoFocus?: boolean;
  onActive: SheetContext["onActive"];
  onChange: (text: string) => void;
  onBold: (start: number, end: number) => void;
  onEnter?: (offset: number) => void;
  onBackspaceEmpty?: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  // React writes the text once. After that the browser owns it, or the caret would jump on typing.
  const [initial] = useState(value);

  useLayoutEffect(() => {
    if (ref.current && ref.current.textContent !== value) ref.current.textContent = value;
  }, [value]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  function boldSelection() {
    const range = selectionIn(ref.current);
    if (range) onBold(range.start, range.end);
  }
  // The toolbar keeps what it gets on focus, and typing makes a new handler with every letter.
  const latestBold = useRef(boldSelection);
  useLayoutEffect(() => {
    latestBold.current = boldSelection;
  });

  function handleKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onEnter?.(selectionIn(ref.current)?.start ?? value.length);
    } else if (event.key === "Backspace" && !value && onBackspaceEmpty) {
      event.preventDefault();
      onBackspaceEmpty();
    } else if (event.key.toLowerCase() === "b" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      boldSelection();
    }
  }

  return (
    <span
      ref={ref}
      role="textbox"
      aria-label={label}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      className={cn(
        "whitespace-pre-wrap rounded-[var(--radius-sm)] outline-none transition-colors hover:bg-secondary/70 focus:bg-secondary/70 focus-visible:ring-2 focus-visible:ring-ring",
        bold && "font-semibold",
        // An empty inline box has no width to click into.
        !value && "inline-block min-h-[1lh] min-w-[1ch] align-top",
      )}
      onFocus={() => onActive(() => latestBold.current())}
      onInput={(event) => onChange(event.currentTarget.textContent ?? "")}
      onKeyDown={handleKeyDown}
      onPaste={(event) => {
        event.preventDefault();
        const pasted = event.clipboardData.getData("text/plain").replace(/\s+/g, " ");
        // Deprecated, but the only insertion the browser's own undo knows about.
        document.execCommand("insertText", false, pasted);
      }}
    >
      {initial}
    </span>
  );
}

/** The selected characters of this text, or null when the selection is elsewhere. */
function selectionIn(element: HTMLElement | null) {
  const selection = window.getSelection();
  if (!element || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return null;

  const before = range.cloneRange();
  before.selectNodeContents(element);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}
