"use client";

import { Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";

import { Button } from "@/src/components/ui/Button";
import { Field } from "@/src/components/ui/Field";
import { Input } from "@/src/components/ui/Input";
import {
  INVOICE_DETAIL_FIELDS,
  INVOICE_DETAIL_MAX_LENGTH,
  type InvoiceDetails,
} from "@/src/lib/invoice-details";
import { cn } from "@/src/lib/utils";
import { updateCompanyDetailsAction } from "./actions";
import type { MemberPreferenceActionState } from "./actions.types";

const initialState: MemberPreferenceActionState = { status: "idle", message: "" };

/** The "Cégadatok" section of /settings: who the contractors' invoices have to be made out to. */
export function CompanyDetailsClient({ value }: { value: InvoiceDetails }) {
  const t = useTranslations("Settings.company");
  // Kept here because React empties the form after a refused save too.
  const [details, setDetails] = useState(value);
  const [state, action, pending] = useActionState(updateCompanyDetailsAction, initialState);

  return (
    <form action={action} className="grid gap-4">
      {INVOICE_DETAIL_FIELDS.map((field) => (
        <Field key={field} label={t(`fields.${field}`)} required>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              name={field}
              value={details[field] ?? ""}
              onChange={(event) => {
                const typed = event.target.value;
                setDetails((current) => ({ ...current, [field]: typed }));
              }}
              maxLength={INVOICE_DETAIL_MAX_LENGTH}
              aria-describedby={describedBy}
              invalid={invalid}
              required
            />
          )}
        </Field>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={cn(
            "text-sm",
            state.status === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {state.message}
        </p>
        <Button type="submit" icon={Save} loading={pending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
