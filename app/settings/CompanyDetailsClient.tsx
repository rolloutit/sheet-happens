"use client";

import { Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";

import { Button } from "@/src/components/ui/Button";
import { Field } from "@/src/components/ui/Field";
import { FormSection } from "@/src/components/ui/FormSection";
import { Input } from "@/src/components/ui/Input";
import {
  COMPANY_FIELD_KEYS,
  contractField,
  contractFieldLimit,
  INVOICE_COMPANY_KEYS,
  type CompanyFieldKey,
} from "@/src/lib/contracts";
import { cn } from "@/src/lib/utils";
import type { CompanyDetails } from "@/src/server/contracts/company";
import { updateCompanyDetailsAction } from "./actions";
import type { MemberPreferenceActionState } from "./actions.types";

const initialState: MemberPreferenceActionState = { status: "idle", message: "" };

const SECTIONS = [
  { id: "invoices", keys: INVOICE_COMPANY_KEYS, required: true },
  {
    id: "contracts",
    keys: COMPANY_FIELD_KEYS.filter((key) => !INVOICE_COMPANY_KEYS.includes(key)),
    required: false,
  },
] as const;

/** The "Cégadatok" section of /settings: our own company, as the invoices and the orders name it. */
export function CompanyDetailsClient({ value }: { value: CompanyDetails }) {
  const t = useTranslations("Settings.company");
  const tField = useTranslations("Contracts.fields");
  // Kept here because React empties the form after a refused save too.
  const [details, setDetails] = useState(value);
  const [state, action, pending] = useActionState(updateCompanyDetailsAction, initialState);

  function change(key: CompanyFieldKey, typed: string) {
    setDetails((current) => ({ ...current, [key]: typed }));
  }

  return (
    <form action={action} className="grid gap-8">
      {SECTIONS.map(({ id: section, keys, required }) => (
        <FormSection
          key={section}
          title={t(`sections.${section}.title`)}
          description={t(`sections.${section}.description`)}
        >
          <div className="grid items-start gap-4 sm:grid-cols-2">
            {keys.map((key) => (
              <Field key={key} label={tField(key)} required={required}>
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    name={key}
                    type={contractField(key).kind === "email" ? "email" : "text"}
                    autoComplete="off"
                    value={details[key] ?? ""}
                    onChange={(event) => change(key, event.target.value)}
                    maxLength={contractFieldLimit(key)}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    required={required}
                  />
                )}
              </Field>
            ))}
          </div>
        </FormSection>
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
