"use client";

import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/src/components/ui/Card";
import { FormSection } from "@/src/components/ui/FormSection";
import type { BadgeProps } from "@/src/components/ui/Badge";
import type { SecurityMethodListProps, SecurityMethodState } from "./SecurityMethodList.types";

const stateTone: Record<SecurityMethodState, BadgeProps["tone"]> = {
  set: "success",
  connected: "success",
  not_enabled: "warning",
  recommended: "info",
};

/** Keys under `Settings.states`. */
const stateLabelKeys = {
  set: "set",
  connected: "connected",
  not_enabled: "notEnabled",
  recommended: "recommended",
} as const satisfies Record<SecurityMethodState, string>;

export function SecurityMethodList({
  title,
  description,
  methods,
  onMethodAction,
  className,
}: SecurityMethodListProps) {
  const t = useTranslations("Settings");

  return (
    <Card variant="elevated" className={className}>
      <CardHeader>
        <CardTitle headingLevel={2}>{title ?? t("methodList.title")}</CardTitle>
        <Badge tone="success">{t("methodList.protected")}</Badge>
      </CardHeader>
      <CardContent>
        <FormSection
          title={t("methodList.sectionTitle")}
          description={description ?? t("methodList.description")}
        >
          <div className="grid gap-3 md:grid-cols-2">
            {methods.map((method) => {
              const Icon = method.icon ?? ShieldCheck;
              return (
                <div
                  key={method.id}
                  className="grid gap-4 rounded-[var(--radius-lg)] border border-border bg-secondary p-4"
                >
                  <div>
                    <Icon className="mb-3 size-5 text-accent" aria-hidden="true" />
                    <p className="font-ui text-sm font-semibold">{method.label}</p>
                    {method.description ? (
                      <p className="mt-1 text-sm text-muted-foreground">{method.description}</p>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Badge tone={stateTone[method.state]}>
                      {method.stateLabel ?? t(`states.${stateLabelKeys[method.state]}`)}
                    </Badge>
                    {onMethodAction && method.actionLabel ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="soft"
                        disabled={method.disabled}
                        onClick={() => onMethodAction(method)}
                      >
                        {method.actionLabel}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </FormSection>
      </CardContent>
    </Card>
  );
}

export { stateTone as securityMethodStateTone };
