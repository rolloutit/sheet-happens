"use client";

import {
  Archive,
  Ban,
  KeyRound,
  LogOut,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Search,
  ShieldCheck,
  UserX,
  X,
  TrendingUp,
  UserMinus,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useCallback, useState, useTransition } from "react";

import { PeopleTable } from "@/src/components/sheet/PeopleTable";
import type { PersonRoleValue, PersonTableRow } from "@/src/components/sheet/PeopleTable";
import { Button } from "@/src/components/ui/Button";
import { FilterChips } from "@/src/components/sheet/FilterChips";
import type { FilterChip } from "@/src/components/sheet/FilterChips";
import { Select } from "@/src/components/ui/Select";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "@/src/components/ui/Dropdown";
import { IconButton } from "@/src/components/ui/IconButton";
import { Input } from "@/src/components/ui/Input";
import { Pager } from "@/src/components/ui/Pager";
import type { MemberPreferenceOptions } from "@/src/lib/member-preferences";
import { usePickerLabels } from "@/src/i18n/picker-labels";
import { personHref, personLinks } from "@/src/lib/person-links";
import { useHistoryParam } from "@/src/lib/use-history-param";
import { deleteSearchParamValue, setSearchParamList } from "@/src/lib/search-params";
import { cn } from "@/src/lib/utils";
import type { AdminPersonRow, PeopleListResult } from "@/src/server/users";
import {
  anonymizeMemberAction,
  changeMemberRoleAction,
  deactivateMemberAction,
  reactivateMemberAction,
  restoreArchivedMemberAction,
  resetMemberTotpAction,
  resendMemberInviteAction,
  revokeMemberSessionsAction,
  revokeMemberInviteAction,
  softDeleteMemberAction,
} from "./actions";
import type { AdminPeopleActionState } from "./actions.types";
import { PayChangeLauncher, type PayChangeTarget } from "../rates/PayChangeLauncher";
import { AnonymizeMemberDialog } from "./AnonymizeMemberDialog";
import { ArchiveMemberDialog } from "./ArchiveMemberDialog";
import { InviteMemberButton } from "./InviteMemberButton";
import { InviteMemberDrawer } from "./InviteMemberDrawer";
import { MEMBER_PARAM } from "./invite-overlay";
import { MemberEditDrawer } from "./MemberEditDrawer";

export type AdminPeopleTableProps = {
  result: PeopleListResult;
  /** The member `?member=` names, who may be on another page of the list. */
  linkedMember: AdminPersonRow | null;
  currentMemberId: string;
  preferenceOptions: MemberPreferenceOptions;
  todayDate: string;
};

type PendingAction =
  | "resend"
  | "revoke"
  | "sessions"
  | "totp"
  | "deactivate"
  | "reactivate"
  | "restore"
  | "role"
  | "archive"
  | "anonymize";

/** The query-string names, which are also the chip keys. */
type PeopleFilterKey = "q" | "state" | "role" | "profile";

type FilterFormState = {
  profile: PeopleListResult["filters"]["profile"];
  query: string;
  role: PeopleListResult["filters"]["role"];
  states: PeopleListResult["filters"]["states"];
};

export function AdminPeopleTable({
  result,
  linkedMember,
  currentMemberId,
  preferenceOptions,
  todayDate,
}: AdminPeopleTableProps) {
  const t = useTranslations("AdminPeople");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const rows = result.rows;
  const [message, setMessage] = useState<AdminPeopleActionState | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [pickedMember, setPickedMember] = useState<AdminPersonRow | null>(null);
  const [linkedMemberId, setLinkedMemberId] = useHistoryParam(MEMBER_PARAM);
  const editingMember = pickedMember ?? (linkedMember?.id === linkedMemberId ? linkedMember : null);
  const [archivingMember, setArchivingMember] = useState<AdminPersonRow | null>(null);
  const [anonymizingMember, setAnonymizingMember] = useState<AdminPersonRow | null>(null);
  const [resettingTotpMember, setResettingTotpMember] = useState<AdminPersonRow | null>(null);
  const [payTarget, setPayTarget] = useState<PayChangeTarget | null>(null);
  const [, startTransition] = useTransition();

  function runAction(
    row: PersonTableRow,
    action: PendingAction,
    callback: () => Promise<AdminPeopleActionState>,
    options: { onSuccess?: () => void } = {},
  ) {
    setPendingKey(`${row.id}:${action}`);
    setMessage(null);

    startTransition(async () => {
      const result = await callback();
      setMessage(result);
      setPendingKey(null);

      if (result.status === "success") {
        options.onSuccess?.();
        router.refresh();
      }
    });
  }

  function isPending(row: PersonTableRow, action: PendingAction) {
    return pendingKey === `${row.id}:${action}`;
  }

  function updatePage(page: number) {
    const params = new URLSearchParams(searchParams.toString());

    if (page <= 1) params.delete("page");
    else params.set("page", String(page));

    router.push(buildUrl(pathname, params) as Route);
  }

  function applyFilters(filters: FilterFormState) {
    const params = new URLSearchParams(searchParams.toString());

    setParam(params, "q", filters.query);
    setSearchParamList(params, "state", filters.states);
    setParam(params, "role", filters.role);
    setParam(params, "profile", filters.profile);
    params.delete("page");
    setMessage(null);

    router.push(buildUrl(pathname, params) as Route);
  }

  function clearFilters() {
    setMessage(null);
    router.push(pathname as Route);
  }

  /**
   * Takes one filter off, rather than re-applying the form. The form may hold edits the user
   * has not applied yet, and pulling a chip should not smuggle those into the URL with it.
   */
  function removeFilter(key: PeopleFilterKey, value?: string) {
    const params = new URLSearchParams(searchParams.toString());

    deleteSearchParamValue(params, key, value);
    params.delete("page");
    setMessage(null);

    router.push(buildUrl(pathname, params) as Route);
  }

  const isFiltered = Boolean(
    result.filters.query ||
    result.filters.states.length ||
    result.filters.role ||
    result.filters.profile,
  );

  const handleInvited = useCallback(
    (invitationMessage: string) => {
      setMessage({ status: "success", message: invitationMessage });
      router.refresh();
    },
    [router],
  );

  return (
    <div className="grid gap-4">
      {message ? (
        <p
          role={message.status === "error" ? "alert" : "status"}
          className={cn(
            "rounded-[var(--radius-md)] border px-3 py-2 text-sm",
            message.status === "error"
              ? "border-destructive/40 bg-destructive-soft text-destructive"
              : "border-success/40 bg-success-soft text-success",
          )}
        >
          {message.message}
        </p>
      ) : null}
      <PeopleFiltersForm
        key={getFilterKey(result.filters)}
        result={result}
        onApply={applyFilters}
        onClear={clearFilters}
        onRemove={removeFilter}
      />
      <PayChangeLauncher
        target={payTarget}
        currencyOptions={preferenceOptions.currencies}
        onClose={() => setPayTarget(null)}
        onSaved={(saved) => setMessage({ status: "success", message: saved })}
      />
      <PeopleTable
        rows={rows}
        personHref={(row) => (getAdminPersonRow(rows, row)?.anonymized ? null : personHref(row.id))}
        labels={{
          caption: t("table.caption"),
          ariaLabel: t("table.ariaLabel"),
          rowActionsLabel: t("table.rowActions"),
          empty: (
            <div className="grid justify-items-center gap-4">
              <p>{isFiltered ? t("table.emptyFiltered") : t("table.emptyInvited")}</p>
              {isFiltered ? (
                <Button type="button" variant="ghost" icon={X} onClick={clearFilters}>
                  {t("filters.clear")}
                </Button>
              ) : (
                <InviteMemberButton variant="soft" />
              )}
            </div>
          ),
          columns: {
            person: t("table.columns.person"),
            profile: t("table.columns.profile"),
            role: t("table.columns.role"),
            state: t("table.columns.state"),
            currency: t("table.columns.currency"),
          },
          profiles: {
            CONTRACTOR: t("profiles.contractor"),
            EMPLOYEE: t("profiles.employee"),
          },
          roles: {
            ADMIN: t("roles.admin"),
            MEMBER: t("roles.member"),
          },
          states: {
            active: t("states.active"),
            inactive: t("states.inactive"),
            invited: t("states.invited"),
            locked: t("states.locked"),
          },
          scheduledProfile: (profile, validFrom) =>
            t("table.scheduledProfile", { profile, validFrom }),
          edit: (row) => t("table.editMember", { name: row.name }),
        }}
        onEdit={(row) => {
          setPickedMember(getAdminPersonRow(rows, row));
          setMessage(null);
        }}
        rowActions={(row) => (
          <div className="flex justify-end">
            <PersonActionsMenu
              row={row}
              currentMemberId={currentMemberId}
              isPending={(action) => isPending(row, action)}
              onChangeRole={(role) => {
                runAction(row, "role", () => changeMemberRoleAction(row.id, role));
              }}
              onResend={() => runAction(row, "resend", () => resendMemberInviteAction(row.id))}
              onRevokeInvite={() =>
                runAction(row, "revoke", () => revokeMemberInviteAction(row.id))
              }
              onRevokeSessions={() =>
                runAction(row, "sessions", () => revokeMemberSessionsAction(row.id))
              }
              onResetTotp={() => {
                setResettingTotpMember(getAdminPersonRow(rows, row));
                setMessage(null);
              }}
              onDeactivate={() =>
                runAction(row, "deactivate", () => deactivateMemberAction(row.id))
              }
              onReactivate={() =>
                runAction(row, "reactivate", () => reactivateMemberAction(row.id))
              }
              onRestore={() => runAction(row, "restore", () => restoreArchivedMemberAction(row.id))}
              onChangePay={() => {
                setPayTarget({ memberId: row.id, memberName: row.name });
                setMessage(null);
              }}
              anonymized={Boolean(getAdminPersonRow(rows, row)?.anonymized)}
              hasKeptTermination={Boolean(getAdminPersonRow(rows, row)?.hasKeptTermination)}
              onAnonymize={() => {
                setAnonymizingMember(getAdminPersonRow(rows, row));
                setMessage(null);
              }}
              onArchive={() => {
                setArchivingMember(getAdminPersonRow(rows, row));
                setMessage(null);
              }}
            />
          </div>
        )}
      />
      <Pager
        page={result.filters.page}
        totalPages={result.totalPages}
        totalItems={result.totalItems}
        showPageNumbers
        onPageChange={updatePage}
        labels={{
          navigation: t("pager.navigation"),
          previous: t("pager.previous"),
          next: t("pager.next"),
          previousPage: t("pager.previousPage"),
          nextPage: t("pager.nextPage"),
          page: (page) => t("pager.page", { page }),
          currentPage: (page) => t("pager.currentPage", { page }),
          summary: (page, totalPages, totalItems) =>
            t("pager.summary", { page, totalPages, totalItems: totalItems ?? 0 }),
        }}
      />
      <ArchiveMemberDialog
        member={archivingMember}
        isEmployee={archivingMember?.profileValue === "EMPLOYEE"}
        pending={archivingMember ? isPending(archivingMember, "archive") : false}
        onOpenChange={(open) => {
          if (!open) setArchivingMember(null);
        }}
        onConfirm={(row) => {
          runAction(row, "archive", () => softDeleteMemberAction(row.id), {
            onSuccess: () => setArchivingMember(null),
          });
        }}
      />
      {anonymizingMember ? (
        <AnonymizeMemberDialog
          member={anonymizingMember}
          pending={isPending(anonymizingMember, "anonymize")}
          onClose={() => setAnonymizingMember(null)}
          onConfirm={(acceptUnsent) => {
            const row = anonymizingMember;
            runAction(row, "anonymize", () => anonymizeMemberAction(row.id, acceptUnsent), {
              onSuccess: () => setAnonymizingMember(null),
            });
          }}
        />
      ) : null}
      <ResetTotpDialog
        member={resettingTotpMember}
        pending={resettingTotpMember ? isPending(resettingTotpMember, "totp") : false}
        onOpenChange={(open) => {
          if (!open) setResettingTotpMember(null);
        }}
        onConfirm={(row) => {
          runAction(row, "totp", () => resetMemberTotpAction(row.id), {
            onSuccess: () => setResettingTotpMember(null),
          });
        }}
      />
      <MemberEditDrawer
        member={editingMember}
        open={Boolean(editingMember)}
        preferenceOptions={preferenceOptions}
        todayDate={todayDate}
        onOpenChange={(open) => {
          if (open) return;
          setPickedMember(null);
          if (linkedMemberId) setLinkedMemberId(null);
        }}
        onResult={setMessage}
        onSaved={() => router.refresh()}
      />
      <InviteMemberDrawer
        preferenceOptions={preferenceOptions}
        todayDate={todayDate}
        onInvited={handleInvited}
      />
    </div>
  );
}

function getAdminPersonRow(rows: AdminPersonRow[], row: PersonTableRow) {
  return rows.find((candidate) => candidate.id === row.id) ?? null;
}

function PeopleFiltersForm({
  result,
  onApply,
  onClear,
  onRemove,
}: {
  result: PeopleListResult;
  onApply: (filters: FilterFormState) => void;
  onClear: () => void;
  onRemove: (key: PeopleFilterKey, value?: string) => void;
}) {
  const t = useTranslations("AdminPeople");
  const pickerLabels = usePickerLabels();
  const [filterForm, setFilterForm] = useState<FilterFormState>(() => ({
    query: result.filters.query,
    states: result.filters.states,
    role: result.filters.role,
    profile: result.filters.profile,
  }));

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onApply(filterForm);
  }

  function clearFilters() {
    setFilterForm({
      query: "",
      states: [],
      role: "",
      profile: "",
    });
    onClear();
  }

  // Built from the applied filters rather than the form, so a chip always describes what the
  // table is actually showing.
  const activeFilters: FilterChip<PeopleFilterKey>[] = [];

  if (result.filters.query) {
    activeFilters.push({
      id: "q",
      label: result.filters.query,
      aria: `${t("filters.search")}: ${result.filters.query}`,
      // The visible chip is the bare term: these pages label their search box with a whole
      // phrase ("Search projects"), which makes a poor prefix once several chips are up.
      leading: <Search className="size-3" aria-hidden="true" />,
    });
  }
  for (const state of result.filters.states) {
    activeFilters.push({
      id: "state",
      value: state,
      label: `${t("filters.state")}: ${t(`states.${state}`)}`,
    });
  }
  if (result.filters.role) {
    activeFilters.push({
      id: "role",
      label: `${t("filters.role")}: ${t(`roles.${result.filters.role.toLowerCase()}`)}`,
    });
  }
  if (result.filters.profile) {
    activeFilters.push({
      id: "profile",
      label: `${t("filters.profile")}: ${t(`profiles.${result.filters.profile.toLowerCase()}`)}`,
    });
  }

  return (
    <div className="grid gap-3">
      <form
        className="flex flex-wrap items-center gap-2 rounded-[var(--radius-lg)] border border-border bg-card p-3"
        onSubmit={submitFilters}
      >
        <div className="min-w-[13rem] flex-1">
          <Input
            name="q"
            type="search"
            value={filterForm.query}
            aria-label={t("filters.search")}
            placeholder={t("filters.searchPlaceholder")}
            onChange={(event) => {
              const query = event.currentTarget.value;

              setFilterForm((current) => ({
                ...current,
                query,
              }));
            }}
          />
        </div>
        <div className="w-[calc(50%-0.25rem)] sm:w-auto sm:min-w-32 sm:max-w-64">
          <Select
            multiple
            label={t("filters.state")}
            // No "all states" option to carry: an empty selection already is that state, so
            // the label becomes the placeholder.
            placeholder={t("filters.allStates")}
            value={filterForm.states}
            labels={pickerLabels.combobox}
            onValueChange={(states) => {
              setFilterForm((current) => ({
                ...current,
                states: states as FilterFormState["states"],
              }));
            }}
            options={[
              { value: "active", label: t("states.active") },
              { value: "inactive", label: t("states.inactive") },
              { value: "invited", label: t("states.invited") },
              { value: "locked", label: t("states.locked") },
            ]}
          />
        </div>
        <div className="w-[calc(50%-0.25rem)] sm:w-auto sm:min-w-32 sm:max-w-64">
          <Select
            label={t("filters.role")}
            placeholder={t("filters.allRoles")}
            value={filterForm.role}
            labels={pickerLabels.combobox}
            onValueChange={(value) => {
              const role = value as FilterFormState["role"];

              setFilterForm((current) => ({
                ...current,
                role,
              }));
            }}
            options={[
              { value: "", label: t("filters.allRoles") },
              { value: "ADMIN", label: t("roles.admin") },
              { value: "MEMBER", label: t("roles.member") },
            ]}
          />
        </div>
        <div className="w-[calc(50%-0.25rem)] sm:w-auto sm:min-w-32 sm:max-w-64">
          <Select
            label={t("filters.profile")}
            placeholder={t("filters.allProfiles")}
            value={filterForm.profile}
            labels={pickerLabels.combobox}
            onValueChange={(value) => {
              const profile = value as FilterFormState["profile"];

              setFilterForm((current) => ({
                ...current,
                profile,
              }));
            }}
            options={[
              { value: "", label: t("filters.allProfiles") },
              { value: "CONTRACTOR", label: t("profiles.contractor") },
              { value: "EMPLOYEE", label: t("profiles.employee") },
            ]}
          />
        </div>
        <Button type="submit" icon={Search} className="ml-auto">
          {t("filters.apply")}
        </Button>
      </form>

      <FilterChips
        chips={activeFilters}
        labels={{
          active: t("filters.active"),
          clear: t("filters.clear"),
          remove: (filter) => t("filters.removeFilter", { filter }),
        }}
        onRemove={onRemove}
        onClear={clearFilters}
        summary={t("filters.showing", {
          start: result.pageStart,
          end: result.pageEnd,
          total: result.totalItems,
        })}
      />
    </div>
  );
}

function getFilterKey(filters: PeopleListResult["filters"]) {
  return [
    filters.query,
    filters.states.join(","),
    filters.role,
    filters.profile,
    filters.page,
    filters.pageSize,
  ].join(":");
}

function setParam(params: URLSearchParams, key: string, value: string | null | undefined) {
  const normalized = typeof value === "string" ? value.trim() : "";

  if (normalized) params.set(key, normalized);
  else params.delete(key);
}

function buildUrl(pathname: string, params: URLSearchParams) {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function PersonActionsMenu({
  row,
  currentMemberId,
  isPending,
  onChangeRole,
  onResend,
  onRevokeInvite,
  onRevokeSessions,
  onResetTotp,
  onDeactivate,
  onReactivate,
  onRestore,
  onArchive,
  onChangePay,
  anonymized,
  hasKeptTermination,
  onAnonymize,
}: {
  row: PersonTableRow;
  currentMemberId: string;
  isPending: (action: PendingAction) => boolean;
  onChangeRole: (role: PersonRoleValue) => void;
  onResend: () => void;
  onRevokeInvite: () => void;
  onRevokeSessions: () => void;
  onResetTotp: () => void;
  onDeactivate: () => void;
  onReactivate: () => void;
  onRestore: () => void;
  onArchive: () => void;
  onChangePay: () => void;
  anonymized: boolean;
  hasKeptTermination: boolean;
  onAnonymize: () => void;
}) {
  const t = useTranslations("AdminPeople");
  const tPay = useTranslations("ClientBilling.dialog");

  // Nothing is left to do with a pseudonym, but its papers have to be found while they are kept.
  if (anonymized) {
    return hasKeptTermination ? (
      <Button asChild variant="link" size="sm">
        <Link
          href={personLinks.termination(row.id)}
          aria-label={`${t("actions.keptDocuments")}: ${row.name}`}
        >
          {t("actions.keptDocuments")}
        </Link>
      </Button>
    ) : null;
  }

  if (row.state === "locked") {
    return (
      <Dropdown>
        <DropdownTrigger asChild>
          <IconButton
            icon={MoreHorizontal}
            label={t("actions.openFor", { name: row.name })}
            size="sm"
            variant="ghost"
          />
        </DropdownTrigger>
        <DropdownContent align="end">
          <DropdownLabel>{t("actions.menuLabel")}</DropdownLabel>
          <DropdownItem disabled={isPending("restore")} onSelect={onRestore}>
            <RotateCcw className="size-4" aria-hidden="true" />
            {t("actions.restoreAccount")}
          </DropdownItem>
          <DropdownSeparator />
          <DropdownItem tone="danger" onSelect={onAnonymize}>
            <UserX className="size-4" aria-hidden="true" />
            {t("actions.anonymize")}
          </DropdownItem>
        </DropdownContent>
      </Dropdown>
    );
  }

  const isSelf = row.id === currentMemberId;
  const nextRole: PersonRoleValue = row.roleValue === "ADMIN" ? "MEMBER" : "ADMIN";

  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <IconButton
          icon={MoreHorizontal}
          label={t("actions.openFor", { name: row.name })}
          size="sm"
          variant="ghost"
        />
      </DropdownTrigger>
      <DropdownContent align="end">
        <DropdownLabel>{t("actions.menuLabel")}</DropdownLabel>
        <DropdownItem onSelect={onChangePay}>
          <TrendingUp className="size-4" aria-hidden="true" />
          {tPay("open")}
        </DropdownItem>
        {!isSelf ? (
          <DropdownItem disabled={isPending("role")} onSelect={() => onChangeRole(nextRole)}>
            <ShieldCheck className="size-4" aria-hidden="true" />
            {nextRole === "ADMIN" ? t("actions.makeAdmin") : t("actions.makeMember")}
          </DropdownItem>
        ) : null}
        {row.state === "invited" ? (
          <>
            <DropdownItem disabled={isPending("resend")} onSelect={onResend}>
              <Mail className="size-4" aria-hidden="true" />
              {t("actions.resendInvitation")}
            </DropdownItem>
            <DropdownItem disabled={isPending("revoke")} onSelect={onRevokeInvite}>
              <Ban className="size-4" aria-hidden="true" />
              {t("actions.revokeInvitation")}
            </DropdownItem>
          </>
        ) : null}
        {row.hasAuthUser && !isSelf ? (
          <>
            <DropdownItem disabled={isPending("sessions")} onSelect={onRevokeSessions}>
              <LogOut className="size-4" aria-hidden="true" />
              {t("actions.revokeSessions")}
            </DropdownItem>
            <DropdownItem disabled={isPending("totp")} onSelect={onResetTotp}>
              <KeyRound className="size-4" aria-hidden="true" />
              {t("actions.resetAuthenticator")}
            </DropdownItem>
          </>
        ) : null}
        {row.state === "active" && !isSelf ? (
          <DropdownItem disabled={isPending("deactivate")} onSelect={onDeactivate}>
            <UserMinus className="size-4" aria-hidden="true" />
            {t("actions.deactivate")}
          </DropdownItem>
        ) : null}
        {row.state === "inactive" && row.hasAuthUser ? (
          <DropdownItem disabled={isPending("reactivate")} onSelect={onReactivate}>
            <RotateCcw className="size-4" aria-hidden="true" />
            {t("actions.reactivate")}
          </DropdownItem>
        ) : null}
        {!isSelf ? (
          <>
            <DropdownSeparator />
            <DropdownItem tone="danger" onSelect={onArchive}>
              <Archive className="size-4" aria-hidden="true" />
              {t("actions.archive")}
            </DropdownItem>
          </>
        ) : null}
      </DropdownContent>
    </Dropdown>
  );
}

function ResetTotpDialog({
  member,
  pending,
  onOpenChange,
  onConfirm,
}: {
  member: AdminPersonRow | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (member: AdminPersonRow) => void;
}) {
  const t = useTranslations("AdminPeople");

  return (
    <Dialog open={Boolean(member)} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {member
              ? t("resetTotpDialog.titleNamed", { name: member.name })
              : t("resetTotpDialog.title")}
          </DialogTitle>
          <DialogDescription>{t("resetTotpDialog.description")}</DialogDescription>
        </DialogHeader>
        <div className="rounded-[var(--radius-md)] border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning">
          {t("resetTotpDialog.warning")}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost" disabled={pending}>
              {t("actions.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            icon={KeyRound}
            loading={pending}
            onClick={() => {
              if (member) onConfirm(member);
            }}
          >
            {t("actions.resetAuthenticator")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
