import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import { SecurityMethodList } from ".";
import type { SecurityMethod } from ".";

const messages = { en, hu };

const methods: SecurityMethod[] = [
  { id: "password", label: "a", state: "set" },
  { id: "google", label: "b", state: "connected" },
  { id: "totp", label: "c", state: "not_enabled" },
  { id: "passkeys", label: "d", state: "recommended" },
];

function renderList(locale: "en" | "hu") {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
      <SecurityMethodList methods={methods} />
    </NextIntlClientProvider>,
  );
}

describe("SecurityMethodList", () => {
  it.each([
    {
      locale: "hu" as const,
      title: "Biztonság",
      texts: [
        "Védett",
        "Bejelentkezési módok",
        "Kezeld a bejelentkezési módokat és a fiókod védelmét.",
        "Beállítva",
        "Kapcsolva",
        "Nincs bekapcsolva",
        "Ajánlott",
      ],
    },
    {
      locale: "en" as const,
      title: "Security",
      texts: [
        "Protected",
        "Sign-in methods",
        "Manage sign-in methods and account protection.",
        "Set",
        "Connected",
        "Not enabled",
        "Recommended",
      ],
    },
  ])("takes every text of the card from the $locale messages", ({ locale, title, texts }) => {
    renderList(locale);

    expect(screen.getByRole("heading", { level: 2, name: title })).toBeInTheDocument();
    for (const text of texts) expect(screen.getByText(text)).toBeInTheDocument();
  });
});
