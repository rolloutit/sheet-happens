"use client";

import { ArrowDown, ArrowUp, Bold, Plus, Trash2, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import {
  text,
  type ContractBlock,
  type FieldRow,
  type Inline,
  type Line,
  type Party,
} from "@/src/lib/contracts";
import { Button } from "../../ui/Button";
import type { ContractSheetProps } from "./ContractSheet.types";
import { InlineEditor, type SheetContext } from "./InlineEditor";

/**
 * A contract document as a page, editable in place. The amounts and dates that come from the pay
 * are locked, and everything else can be rewritten.
 */
export function ContractSheet({
  kind,
  content,
  values,
  language,
  readOnly = false,
  onChange,
  onGapClick,
}: ContractSheetProps) {
  const t = useTranslations("Contracts");
  const activeBold = useRef<(() => void) | null>(null);
  const sheet: SheetContext = {
    kind,
    values,
    language,
    readOnly,
    onGapClick,
    onActive: (toggle) => {
      activeBold.current = toggle;
    },
  };
  const paragraphs = content.blocks.filter((block) => block.type === "paragraph");
  const change = (block: ContractBlock) =>
    onChange?.({
      ...content,
      blocks: content.blocks.map((other) => (other.id === block.id ? block : other)),
    });

  return (
    <div className="grid gap-3">
      {readOnly ? null : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="soft"
            icon={Bold}
            // Keeps the selection in the text, which a click would otherwise clear.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => activeBold.current?.()}
          >
            {t("editor.bold")}
          </Button>
        </div>
      )}
      <article
        aria-label={t(`sheet.label.${language}`, { kind })}
        lang={language}
        className="mx-auto grid w-full max-w-[52rem] gap-6 rounded-[var(--radius-md)] border border-border bg-card px-4 py-8 text-sm leading-6 text-card-foreground shadow-panel sm:px-10 sm:py-12"
      >
        {content.blocks.map((block) => {
          switch (block.type) {
            case "title":
              return (
                <h2 key={block.id} className="text-center text-xl font-semibold leading-8">
                  <InlineEditor
                    sheet={sheet}
                    inlines={block.content}
                    place={t("sheet.titleText")}
                    onChange={(inlines) => change({ ...block, content: inlines })}
                  />
                </h2>
              );
            case "paragraph":
              return (
                <p key={block.id}>
                  <InlineEditor
                    sheet={sheet}
                    inlines={block.content}
                    place={
                      // The last one closes the document, and the first of several introduces it.
                      block === paragraphs.at(-1)
                        ? t("sheet.paragraph")
                        : block === paragraphs[0]
                          ? t("sheet.introduction")
                          : t("sheet.middle", { number: paragraphs.indexOf(block) + 1 })
                    }
                    onChange={(inlines) => change({ ...block, content: inlines })}
                  />
                </p>
              );
            case "parties":
              return (
                <div
                  key={block.id}
                  className="grid divide-y divide-border border border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0"
                >
                  {block.parties.map((party, index) => (
                    <PartyColumn
                      key={index}
                      sheet={sheet}
                      party={party}
                      number={index + 1}
                      onChange={(next) =>
                        change({ ...block, parties: replaceAt(block.parties, index, next) })
                      }
                    />
                  ))}
                </div>
              );
            case "fieldTable":
              return (
                <FieldTable
                  key={block.id}
                  sheet={sheet}
                  rows={block.rows}
                  onChange={(rows) => change({ ...block, rows })}
                />
              );
            case "numberedList":
              return (
                <ClauseList
                  key={block.id}
                  sheet={sheet}
                  items={block.items}
                  onChange={(items) => change({ ...block, items })}
                />
              );
            case "signatures":
              return (
                <div key={block.id} className="grid gap-10 pt-10 sm:grid-cols-2">
                  {block.signatures.map((signature, index) => (
                    <div
                      key={index}
                      className="grid justify-items-center border-t border-border-strong pt-2 text-center"
                    >
                      {signature.map((line, at) => (
                        <InlineEditor
                          key={line.id}
                          sheet={sheet}
                          inlines={line.content}
                          place={t("sheet.textOf", {
                            place: t("sheet.signature", { number: index + 1 }),
                            number: at + 1,
                          })}
                          onChange={(inlines) =>
                            change({
                              ...block,
                              signatures: replaceAt(
                                block.signatures,
                                index,
                                replaceAt(signature, at, { ...line, content: inlines }),
                              ),
                            })
                          }
                        />
                      ))}
                    </div>
                  ))}
                </div>
              );
          }
        })}
      </article>
    </div>
  );
}

function PartyColumn({
  sheet,
  party,
  number,
  onChange,
}: {
  sheet: SheetContext;
  party: Party;
  number: number;
  onChange: (party: Party) => void;
}) {
  const t = useTranslations("Contracts.sheet");
  const name = t("partyName", { number });

  return (
    <div className="grid content-start gap-1 p-4">
      <p className="text-muted-foreground">
        <InlineEditor
          sheet={sheet}
          inlines={party.role}
          place={t("partyRole", { number })}
          onChange={(role) => onChange({ ...party, role })}
        />
      </p>
      <p className="text-base font-semibold">
        <InlineEditor
          sheet={sheet}
          inlines={party.name}
          place={name}
          onChange={(next) => onChange({ ...party, name: next })}
        />
      </p>
      {party.lines.map((line, index) => {
        const label = plainText(line.label);
        return (
          <p key={line.id}>
            {/* The label is ours to word; only what follows it is about the party. */}
            <span className="text-muted-foreground">{label}: </span>
            <InlineEditor
              sheet={sheet}
              inlines={line.content}
              place={`${t("partyRole", { number })}, ${label}`}
              onChange={(content) =>
                onChange({ ...party, lines: replaceAt(party.lines, index, { ...line, content }) })
              }
            />
          </p>
        );
      })}
    </div>
  );
}

function FieldTable({
  sheet,
  rows,
  onChange,
}: {
  sheet: SheetContext;
  rows: FieldRow[];
  onChange: (rows: FieldRow[]) => void;
}) {
  const t = useTranslations("Contracts.sheet");
  /** The line or row made by the last key press or click, which gets the caret. */
  const [created, setCreated] = useState<string | null>(null);

  function newId() {
    const id = crypto.randomUUID();
    setCreated(id);
    return id;
  }
  const move = (index: number, by: 1 | -1) => {
    const next = [...rows];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    onChange(next);
  };

  return (
    <div className="grid gap-3">
      <dl className="divide-y divide-border border border-border">
        {rows.map((row, index) => {
          const name = plainText(row.label).trim() || t("unnamedRow", { number: index + 1 });
          const setRow = (next: FieldRow) => onChange(replaceAt(rows, index, next));
          const setLines = (lines: Line[]) => setRow({ ...row, lines });

          return (
            <div
              key={row.id}
              className="grid sm:grid-cols-[minmax(0,2fr)_minmax(0,5fr)] sm:divide-x sm:divide-border"
            >
              <dt className="grid content-start gap-2 px-4 pt-3 font-semibold sm:pb-3">
                <InlineEditor
                  sheet={sheet}
                  inlines={row.label}
                  place={t("rowLabel", { number: index + 1 })}
                  autoFocus={row.id === created}
                  onChange={(label) => setRow({ ...row, label })}
                />
                {sheet.readOnly ? null : (
                  <span className="-ml-1.5 flex gap-0.5 font-normal">
                    <RowButton
                      icon={ArrowUp}
                      label={t("moveUp", { row: name })}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    />
                    <RowButton
                      icon={ArrowDown}
                      label={t("moveDown", { row: name })}
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                    />
                    <RowButton
                      icon={Plus}
                      label={t("addLine", { row: name })}
                      onClick={() =>
                        setLines([
                          ...row.lines,
                          { id: newId(), bullet: row.lines.at(-1)?.bullet, content: [] },
                        ])
                      }
                    />
                    {holdsValue(row.lines) ? null : (
                      <RowButton
                        icon={Trash2}
                        label={t("removeRow", { row: name })}
                        onClick={() => onChange(rows.filter((other) => other.id !== row.id))}
                      />
                    )}
                  </span>
                )}
              </dt>
              <dd className="grid content-start gap-1 px-4 py-3">
                {row.lines.map((line, at) => (
                  <p
                    key={line.id}
                    className={line.bullet ? "grid grid-cols-[1rem_minmax(0,1fr)]" : undefined}
                  >
                    {line.bullet ? <span aria-hidden="true">•</span> : null}
                    <InlineEditor
                      sheet={sheet}
                      inlines={line.content}
                      place={
                        row.lines.length > 1 ? t("textOf", { place: name, number: at + 1 }) : name
                      }
                      autoFocus={line.id === created}
                      onChange={(content) =>
                        setLines(replaceAt(row.lines, at, { ...line, content }))
                      }
                      onSplit={(before, after) =>
                        setLines([
                          ...row.lines.slice(0, at),
                          { ...line, content: before },
                          { ...line, id: newId(), content: after },
                          ...row.lines.slice(at + 1),
                        ])
                      }
                      onRemove={
                        row.lines.length > 1
                          ? () => {
                              setCreated(null);
                              setLines(row.lines.filter((other) => other.id !== line.id));
                            }
                          : undefined
                      }
                    />
                  </p>
                ))}
              </dd>
            </div>
          );
        })}
      </dl>
      {sheet.readOnly ? null : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={Plus}
            onClick={() => {
              const id = newId();
              onChange([
                ...rows,
                { id, label: [text(t("newRow"))], lines: [{ id: `${id}-1`, content: [] }] },
              ]);
            }}
          >
            {t("addRow")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The numbered clauses. The number is only shown, so one can be added or taken out anywhere. */
function ClauseList({
  sheet,
  items,
  onChange,
}: {
  sheet: SheetContext;
  items: Line[];
  onChange: (items: Line[]) => void;
}) {
  const t = useTranslations("Contracts.sheet");
  const [created, setCreated] = useState<string | null>(null);

  function newId() {
    const id = crypto.randomUUID();
    setCreated(id);
    return id;
  }

  return (
    <div className="grid gap-3">
      <ol className="grid gap-3">
        {items.map((item, index) => {
          const number = index + 1;
          const remove = () => {
            setCreated(null);
            onChange(items.filter((other) => other.id !== item.id));
          };
          return (
            <li key={item.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] gap-x-1">
              <span aria-hidden="true">{number}.</span>
              <p>
                <InlineEditor
                  sheet={sheet}
                  inlines={item.content}
                  place={t("clause", { number })}
                  autoFocus={item.id === created}
                  onChange={(content) => onChange(replaceAt(items, index, { ...item, content }))}
                  onSplit={(before, after) =>
                    onChange([
                      ...items.slice(0, index),
                      { ...item, content: before },
                      { ...item, id: newId(), content: after },
                      ...items.slice(index + 1),
                    ])
                  }
                  onRemove={remove}
                />
              </p>
              {sheet.readOnly || holdsValue([item]) ? null : (
                <RowButton icon={Trash2} label={t("removeClause", { number })} onClick={remove} />
              )}
            </li>
          );
        })}
      </ol>
      {sheet.readOnly ? null : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={Plus}
            onClick={() => onChange([...items, { id: newId(), content: [] }])}
          >
            {t("addClause")}
          </Button>
        </div>
      )}
    </div>
  );
}

function RowButton({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-[var(--radius-sm)] text-muted-foreground outline-none transition hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}

/** Text with an amount or a date in it cannot be taken out of a document. */
function holdsValue(lines: Line[]) {
  return lines.some((line) => line.content.some((item) => item.type === "value"));
}

function plainText(inlines: readonly Inline[]) {
  return inlines.map((item) => (item.type === "text" ? item.text : "")).join("");
}

function replaceAt<T extends readonly unknown[]>(list: T, index: number, value: T[number]): T {
  return list.map((item, at) => (at === index ? value : item)) as unknown as T;
}
