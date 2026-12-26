"use client";

import { Archive } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Button } from "@/src/components/ui/Button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/src/components/ui/Dialog";
import { personLinks } from "@/src/lib/person-links";

export function ArchiveMemberDialog<Member extends { id: string; name: string }>({
  member,
  isEmployee,
  pending,
  onOpenChange,
  onConfirm,
}: {
  member: Member | null;
  /** Then there may be an employment to end on paper, too. */
  isEmployee: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (member: Member) => void;
}) {
  const t = useTranslations("AdminPeople");

  return (
    <Dialog open={Boolean(member)} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {member
              ? t("archiveDialog.titleNamed", { name: member.name })
              : t("archiveDialog.title")}
          </DialogTitle>
          <DialogDescription>{t("archiveDialog.description")}</DialogDescription>
        </DialogHeader>
        <div className="rounded-[var(--radius-md)] border border-destructive/30 bg-destructive-soft px-3 py-2 text-sm text-destructive">
          {t("archiveDialog.warning")}
        </div>
        {member && isEmployee ? (
          <p className="text-sm leading-6 text-muted-foreground">
            {t.rich("archiveDialog.termination", {
              link: (chunks) => (
                <Link
                  href={personLinks.termination(member.id)}
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost" disabled={pending}>
              {t("actions.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="danger"
            icon={Archive}
            loading={pending}
            onClick={() => {
              if (member) onConfirm(member);
            }}
          >
            {t("actions.archiveMember")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
