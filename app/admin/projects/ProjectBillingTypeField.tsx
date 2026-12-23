"use client";

import { useTranslations } from "next-intl";

import { Field } from "@/src/components/ui/Field";
import { Select } from "@/src/components/ui/Select";
import type { ProjectBillingType } from "@/src/server/projects";

/** How the client pays. Submits as `billingType`; shared by the create and the edit form. */
export function ProjectBillingTypeField({
  id: fieldId,
  defaultValue = "HOURLY",
  error,
}: {
  id?: string;
  defaultValue?: ProjectBillingType;
  error?: string;
}) {
  const t = useTranslations("AdminProjects.billing");

  return (
    <Field id={fieldId} label={t("label")} hint={t("hint")} error={error}>
      {({ id, describedBy, invalid }) => (
        <Select
          id={id}
          name="billingType"
          label={t("label")}
          defaultValue={defaultValue}
          aria-describedby={describedBy}
          invalid={invalid}
          searchable={false}
          options={[
            { value: "HOURLY", label: t("hourly") },
            { value: "FIXED_FEE", label: t("fixedFee") },
          ]}
        />
      )}
    </Field>
  );
}
