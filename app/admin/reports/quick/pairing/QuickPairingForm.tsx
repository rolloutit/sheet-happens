"use client";

import { RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { Combobox } from "@/src/components/ui/Combobox";
import { Input } from "@/src/components/ui/Input";
import { ProjectColorSwatch } from "@/src/components/ui/ProjectColorSwatch";
import { ResultBanner } from "@/src/components/ui/ResultBanner";
import { formatDateTime } from "@/src/lib/formatting";
import type { ProjectColorToken } from "@/src/lib/project-colors";
import type {
  CostTypeChoice,
  QuickCostTypeOption,
  QuickMemberRow,
  QuickPairing,
  QuickPairingChanges,
} from "@/src/server/quick";
import { fetchQuickCostTypesAction, saveQuickPairingAction } from "../actions";
import type { QuickActionState } from "../actions.types";

/** Values of the picker that are no cost type. */
const NONE = "";
const CREATE = "create";

/** Which project and person is which in QUiCK. Every section is saved on its own. */
export function QuickPairingForm({
  pairing,
  timezone,
}: {
  pairing: QuickPairing;
  timezone: string;
}) {
  return (
    <>
      <CostTypeList pairing={pairing} timezone={timezone} />
      <General pairing={pairing} />
      <Projects pairing={pairing} />
      <People pairing={pairing} />
    </>
  );
}

function CostTypeList({ pairing, timezone }: { pairing: QuickPairing; timezone: string }) {
  const t = useTranslations("QuickSplit.pairing");
  const tErrors = useTranslations("QuickSplit.quickErrors");
  const locale = useLocale();
  const { result, pending, run } = useQuickAction();
  const { isConfigured, costTypesSyncedAt, partnersError } = pairing;
  const isFetched = useRef(false);

  // The page opens at once with the list that was kept, and the fresh one takes its place.
  useEffect(() => {
    if (!isConfigured || isFetched.current) return;
    isFetched.current = true;
    // A lost connection must not take the whole page away, as nobody pressed anything.
    const failed = { status: "error", message: t("errors.failed") } as const;
    run(() => fetchQuickCostTypesAction().catch(() => failed), { isQuiet: true });
  });
  const known = pairing.costTypes.filter(({ state }) => state === "known").length;
  // When QUiCK is down, both lists fail for the same reason, and once is enough to say it.
  const isRepeated = partnersError !== null && result?.message === tErrors(partnersError);

  return (
    <Section
      id="quick-list"
      title={t("list.title")}
      description={
        costTypesSyncedAt
          ? t("list.synced", {
              count: known,
              date: formatDateTime(costTypesSyncedAt, locale, { timeZone: timezone }),
            })
          : t("list.never")
      }
    >
      {result && !isRepeated ? (
        <ResultBanner tone={result.status}>{result.message}</ResultBanner>
      ) : null}
      {partnersError ? (
        <ResultBanner tone={isConfigured ? "warning" : "info"}>
          {tErrors(partnersError)} {t("list.partnersMissing")}
        </ResultBanner>
      ) : null}
      {isConfigured ? (
        <Button
          type="button"
          variant="soft"
          icon={RefreshCw}
          loading={pending}
          className="justify-self-start"
          onClick={() => run(() => fetchQuickCostTypesAction())}
        >
          {t("list.fetch")}
        </Button>
      ) : null}
    </Section>
  );
}

function General({ pairing }: { pairing: QuickPairing }) {
  const t = useTranslations("QuickSplit.pairing.general");
  const { edits, edit, submit, form } = useSection<CostTypeChoice | null>();
  const fields = [
    { key: "salaryCostType", saved: pairing.salaryCostTypeId, newName: "" },
    { key: "internalCostType", saved: pairing.internalCostTypeId, newName: "" },
  ] as const;

  return (
    <Section id="quick-general" title={t("title")} description={t("description")}>
      <SectionForm
        {...form}
        onSubmit={() =>
          submit({
            settings: {
              salaryCostType: edits.salaryCostType,
              internalCostType: edits.internalCostType,
            },
          })
        }
      >
        <div className="grid items-start gap-4 sm:grid-cols-2">
          {fields.map(({ key, saved, newName }) => (
            <div key={key} className="grid min-w-0 content-start gap-1.5">
              <span className="font-ui text-sm font-semibold text-foreground">{t(key)}</span>
              <CostTypeField
                label={t(key)}
                options={pairing.costTypes}
                saved={saved}
                edit={edits[key]}
                newName={newName}
                onEdit={(choice) => edit(key, choice)}
              />
              <span className="text-xs leading-5 text-muted-foreground">{t(`${key}Hint`)}</span>
            </div>
          ))}
        </div>
      </SectionForm>
    </Section>
  );
}

function Projects({ pairing }: { pairing: QuickPairing }) {
  const t = useTranslations("QuickSplit.pairing.projects");
  const { edits, edit, submit, form } = useSection<CostTypeChoice | null>();
  const { projects, costTypes, internalCostTypeId } = pairing;
  const suggested = projects.filter(
    (row) => row.suggestedCostTypeId && edits[row.projectId] === undefined,
  );
  const internal = costTypes.find(({ id }) => id === internalCostTypeId);

  return (
    <Section id="quick-projects" title={t("title")} description={t("description")}>
      <SectionForm
        {...form}
        onSubmit={() =>
          submit({
            projects: Object.entries(edits).map(([projectId, costType]) => ({
              projectId,
              costType: costType ?? null,
            })),
          })
        }
        extra={
          suggested.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                for (const row of suggested) edit(row.projectId, { id: row.suggestedCostTypeId! });
              }}
            >
              {t("suggest", { count: suggested.length })}
            </Button>
          ) : null
        }
      >
        <ul className="divide-y divide-border">
          {projects.map((row) => (
            <li
              key={row.projectId}
              className="grid items-start gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] sm:gap-4"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold text-foreground sm:pt-2">
                <ProjectColorSwatch
                  colorToken={row.projectColorToken as ProjectColorToken}
                  size="sm"
                />
                {row.projectName}
                {row.isInternal ? <Badge tone="neutral">{t("internal")}</Badge> : null}
              </span>
              <CostTypeField
                label={t("costTypeOf", { project: row.projectName })}
                options={costTypes}
                saved={row.costTypeId}
                edit={edits[row.projectId]}
                newName={row.projectName}
                noneLabel={
                  row.isInternal && internal
                    ? t("internalType", { name: internal.name })
                    : undefined
                }
                onEdit={(choice) => edit(row.projectId, choice)}
              />
            </li>
          ))}
        </ul>
      </SectionForm>
    </Section>
  );
}

type MemberEdit = { partnerId?: number | null; restCostType?: CostTypeChoice | null };

/** A suggestion counts as chosen until somebody chooses something else. */
const chosenPartner = ({ partner, suggestion }: QuickMemberRow, edit: MemberEdit | undefined) =>
  edit?.partnerId !== undefined ? edit.partnerId : (suggestion?.partner.id ?? partner?.id ?? null);

function memberChange(row: QuickMemberRow, edit: MemberEdit | undefined) {
  const { memberId, partner, suggestion } = row;
  const isSuggested = suggestion !== null && edit?.partnerId === undefined;
  const before = partner?.id ?? null;
  const partnerId = chosenPartner(row, edit);
  // Taking a suggestion away is a choice too, and has to be saved.
  const isChanged = partnerId !== before || (suggestion !== null && edit?.partnerId !== undefined);
  if (!isChanged && edit?.restCostType === undefined) return [];
  return [
    {
      ...{ memberId, restCostType: edit?.restCostType },
      ...(isChanged ? { partnerId } : {}),
      ...(isSuggested ? { suggestedOver: before } : {}),
    },
  ];
}

function People({ pairing }: { pairing: QuickPairing }) {
  const t = useTranslations("QuickSplit.pairing.people");
  const { edits, edit, submit, form } = useSection<MemberEdit>();
  const { members } = pairing;
  // A suggestion gives way once its partner was chosen for somebody else.
  const chosen = new Set(members.map(({ memberId }) => edits[memberId]?.partnerId));
  const current = (row: QuickMemberRow) =>
    edits[row.memberId]?.partnerId === undefined && chosen.has(row.suggestion?.partner.id ?? null)
      ? { ...row, suggestion: null }
      : row;
  const changes = members.flatMap((row) => memberChange(current(row), edits[row.memberId]));
  const suggestedCount = changes.filter((change) => "suggestedOver" in change).length;

  // By what is saved, so that nobody moves to another list while they are being edited.
  const isSet = (row: QuickMemberRow) => row.partner !== null && !row.isPartnerClient;
  const missing = members.filter((row) => !isSet(row) && !row.suggestion);
  const suggested = members.filter((row) => row.suggestion);
  const done = members.filter(isSet);
  const list = (rows: readonly QuickMemberRow[]) => (
    <>
      <div
        aria-hidden
        className="hidden gap-4 pt-2 text-xs font-semibold text-muted-foreground sm:grid sm:grid-cols-3"
      >
        <span className="col-start-2">{t("partnerField")}</span>
        {rows.some(({ isEmployee }) => isEmployee) ? <span>{t("restField")}</span> : null}
      </div>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <PersonRow
            key={row.memberId}
            row={current(row)}
            pairing={pairing}
            edit={edits[row.memberId]}
            onEdit={(next) => edit(row.memberId, (before) => ({ ...before, ...next }))}
          />
        ))}
      </ul>
    </>
  );

  return (
    <Section
      id="quick-people"
      title={t("title")}
      description={
        <>
          <p>{t("description")}</p>
          <ul className="mt-1.5 grid list-disc gap-1.5 pl-5">
            {(["contractorHelp", "employeeHelp", "restHelp"] as const).map((key) => (
              <li key={key}>
                {t.rich(key, {
                  strong: (chunks) => (
                    <strong className="font-semibold text-foreground">{chunks}</strong>
                  ),
                })}
              </li>
            ))}
          </ul>
        </>
      }
    >
      <SectionForm
        {...form}
        isChanged={changes.length > 0}
        onSubmit={() => submit({ members: changes })}
        extra={
          suggestedCount > 0 ? (
            <span className="text-sm text-muted-foreground">
              {t("savesSuggested", { count: suggestedCount })}
            </span>
          ) : null
        }
      >
        {(
          [
            ["missing", missing],
            ["suggested", suggested],
          ] as const
        ).map(([key, rows]) =>
          rows.length > 0 ? (
            <section key={key} aria-labelledby={`quick-people-${key}`} className="min-w-0">
              <h3
                id={`quick-people-${key}`}
                className="font-ui text-sm font-semibold text-foreground"
              >
                {t(`groups.${key}.title`, { count: rows.length })}
              </h3>
              <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
                {t(`groups.${key}.hint`)}
              </p>
              {list(rows)}
            </section>
          ) : null,
        )}
        {done.length > 0 ? (
          <details className="min-w-0">
            <summary className="w-fit cursor-pointer rounded-[var(--radius-sm)] py-1 font-ui text-sm font-semibold text-foreground">
              {t("groups.done.title", { count: done.length })}
            </summary>
            {list(done)}
          </details>
        ) : null}
      </SectionForm>
    </Section>
  );
}

function PersonRow({
  row,
  pairing,
  edit,
  onEdit,
}: {
  row: QuickMemberRow;
  pairing: QuickPairing;
  edit: MemberEdit | undefined;
  onEdit: (next: MemberEdit) => void;
}) {
  const t = useTranslations("QuickSplit.pairing.people");
  const noteId = useId();
  const { memberName, isEmployee, partner, isPartnerClient, suggestion, restCostTypeId } = row;
  const { partners, costTypes, salaryCostTypeId } = pairing;
  const salary = costTypes.find(({ id }) => id === salaryCostTypeId);
  const chosen = chosenPartner(row, edit);
  const listed = partners ?? [];
  // One that cannot be chosen any more is still shown where it was.
  const choices =
    partner && !listed.some(({ id }) => id === partner.id) ? [partner, ...listed] : listed;
  const notes = [
    isPartnerClient ? t("clientPartner", { partner: partner!.name }) : null,
    suggestion && chosen === suggestion.partner.id
      ? suggestion.invoiceNumber
        ? t("byInvoice", { number: suggestion.invoiceNumber })
        : t("byName")
      : null,
  ].filter((note) => note !== null);
  const fieldLabel = "text-xs font-semibold text-muted-foreground sm:hidden";

  return (
    <li className="grid items-start gap-2 py-3 sm:grid-cols-3 sm:gap-4">
      <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold text-foreground sm:pt-2">
        {memberName}
        <Badge tone="neutral">{t(isEmployee ? "employee" : "contractor")}</Badge>
      </span>
      <div className="grid min-w-0 gap-1.5">
        <span aria-hidden className={fieldLabel}>
          {t("partnerField")}
        </span>
        <Combobox
          label={t("partnerOf", { name: memberName })}
          labels={{ searchPlaceholder: t("searchPartner"), empty: t("noPartnerFound") }}
          value={chosen === null ? NONE : String(chosen)}
          disabled={!partners && !partner}
          aria-describedby={notes.length > 0 ? noteId : undefined}
          options={[
            { value: NONE, label: t("noPartner") },
            ...choices.map(({ id, name }) => ({ value: String(id), label: name })),
          ]}
          onValueChange={(value) => onEdit({ partnerId: value === NONE ? null : Number(value) })}
        />
        {notes.length > 0 ? (
          <p id={noteId} className="text-xs leading-5 text-muted-foreground">
            {notes.join(" ")}
          </p>
        ) : null}
      </div>
      {isEmployee ? (
        <div className="grid min-w-0 gap-1.5">
          <span aria-hidden className={fieldLabel}>
            {t("restField")}
          </span>
          <CostTypeField
            label={t("restOf", { name: memberName })}
            options={costTypes}
            saved={restCostTypeId}
            edit={edit?.restCostType}
            newName=""
            noneLabel={salary ? t("generalRest", { name: salary.name }) : t("generalRestUnset")}
            onEdit={(choice) => onEdit({ restCostType: choice })}
          />
        </div>
      ) : null}
    </li>
  );
}

/** What QUiCK has, and a new one by name. A new one is only created there with its first cost. */
function CostTypeField({
  label,
  options,
  saved,
  edit,
  newName,
  noneLabel,
  onEdit,
}: {
  label: string;
  options: readonly QuickCostTypeOption[];
  saved: string | null;
  /** Undefined while nothing was changed. */
  edit: CostTypeChoice | null | undefined;
  newName: string;
  noneLabel?: string;
  onEdit: (choice: CostTypeChoice | null) => void;
}) {
  const t = useTranslations("QuickSplit.pairing.field");
  const isNew = edit != null && "name" in edit;
  const value =
    edit === undefined ? (saved ?? NONE) : edit === null ? NONE : isNew ? CREATE : edit.id;

  return (
    <div className="grid min-w-0 gap-2">
      <Combobox
        label={label}
        labels={{ searchPlaceholder: t("search"), empty: t("noneFound") }}
        value={value}
        options={[
          { value: NONE, label: noneLabel ?? t("none") },
          { value: CREATE, label: t("create"), keywords: ["new", "új"] },
          ...options
            // One that is gone can stay, but nobody can choose it any more.
            .filter(({ id, state }) => state !== "missing" || id === saved)
            .map(({ id, name, state }) => ({
              ...{ value: id, label: name },
              meta: state === "known" ? undefined : t(state),
            })),
        ]}
        onValueChange={(next) =>
          onEdit(next === NONE ? null : next === CREATE ? { name: newName } : { id: next })
        }
      />
      {isNew ? (
        <>
          <Input
            aria-label={t("newNameOf", { field: label })}
            placeholder={t("newName")}
            autoComplete="off"
            maxLength={100}
            value={edit.name}
            onChange={(event) => onEdit({ name: event.target.value })}
          />
          <p className="text-xs leading-5 text-muted-foreground">{t("createHint")}</p>
        </>
      ) : null}
    </div>
  );
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="grid min-w-0 gap-4 rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-soft"
    >
      <div>
        <h2 id={id} className="font-display text-lg font-semibold text-foreground">
          {title}
        </h2>
        <div className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">{description}</div>
      </div>
      {children}
    </section>
  );
}

function SectionForm({
  result,
  pending,
  isChanged,
  onSubmit,
  extra,
  children,
}: {
  result: QuickActionState | null;
  pending: boolean;
  isChanged: boolean;
  onSubmit: () => void;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("QuickSplit.pairing");

  return (
    <form
      noValidate
      className="grid min-w-0 gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
      {result ? <ResultBanner tone={result.status}>{result.message}</ResultBanner> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={pending} disabled={!isChanged}>
          {t("save")}
        </Button>
        {extra}
      </div>
    </form>
  );
}

/**
 * Only what was changed, by row: saving the rest too would undo what another admin saved in the
 * meantime.
 */
function useSection<Edit>() {
  const [edits, setEdits] = useState<Record<string, Edit | undefined>>({});
  const { result, pending, run, clear } = useQuickAction();

  function edit(key: string, next: Edit | ((before: Edit | undefined) => Edit)) {
    clear();
    setEdits((before) => ({
      ...before,
      [key]: typeof next === "function" ? (next as (value?: Edit) => Edit)(before[key]) : next,
    }));
  }
  return {
    ...{ edits, edit },
    submit: (changes: QuickPairingChanges) =>
      run(() => saveQuickPairingAction(changes), { onSuccess: () => setEdits({}) }),
    form: { result, pending, isChanged: Object.keys(edits).length > 0 },
  };
}

function useQuickAction() {
  const [result, setResult] = useState<QuickActionState | null>(null);
  const [pending, startTransition] = useTransition();

  /** `isQuiet`: nobody asked for it by hand, so only an error is worth a message. */
  function run(
    action: () => Promise<QuickActionState>,
    { onSuccess, isQuiet = false }: { onSuccess?: () => void; isQuiet?: boolean } = {},
  ) {
    setResult(null);
    startTransition(async () => {
      const next = await action();
      // Together with the saved rows from the server, so the old values never show in between.
      startTransition(() => {
        setResult(isQuiet && next.status === "success" ? null : next);
        if (next.status === "success") onSuccess?.();
      });
    });
  }
  return { result, pending, run, clear: () => setResult(null) };
}
