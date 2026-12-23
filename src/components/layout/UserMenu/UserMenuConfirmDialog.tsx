"use client";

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
import { cn } from "@/src/lib/utils";
import type { UserMenuConfirmDialogProps } from "./UserMenu.types";

/** The question a `confirm` action asks before it fires, from the account menu or from `⌘K`. */
export function UserMenuConfirmDialog({ action, onClose, onConfirm }: UserMenuConfirmDialogProps) {
  const confirm = action?.confirm;
  if (!action || !confirm) return null;

  const Icon = action.icon;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-md" closeLabel={confirm.closeLabel}>
        <DialogHeader>
          <div className="flex items-center gap-2">
            {Icon ? (
              <Icon
                className={cn(
                  "size-4",
                  action.tone === "danger" ? "text-destructive" : "text-accent",
                )}
                aria-hidden="true"
              />
            ) : null}
            <DialogTitle>{confirm.title}</DialogTitle>
          </div>
          <DialogDescription>{confirm.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              {confirm.cancelLabel}
            </Button>
          </DialogClose>
          <DialogClose asChild>
            <Button
              type="button"
              variant={action.tone === "danger" ? "danger" : "primary"}
              icon={Icon}
              onClick={() => onConfirm?.(action.id)}
            >
              {confirm.confirmLabel}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
