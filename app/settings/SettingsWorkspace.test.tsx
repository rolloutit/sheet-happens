import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import { SettingsWorkspace } from "./SettingsWorkspace";

const { search } = vi.hoisted(() => ({ search: { current: "" } }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.current),
}));
vi.mock("./SecuritySettingsClient", () => ({ SecuritySettingsClient: () => null }));
vi.mock("./ConnectedAppsClient", () => ({ ConnectedAppsClient: () => null }));
vi.mock("./ApiTokensClient", () => ({ ApiTokensClient: () => null }));
vi.mock("./ProfilePreferencesClient", () => ({
  ProfilePhotoSettings: () => null,
  ProfilePreferencesClient: () => null,
}));

type Props = ComponentProps<typeof SettingsWorkspace>;

function workspace(defaultSection: Props["defaultSection"]) {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SettingsWorkspace
        defaultSection={defaultSection}
        member={{
          name: "Test Admin",
          initials: "TA",
          email: "admin@example.com",
          profile: "employee",
          timezone: "UTC",
          durationDisplayFormat: "DECIMAL_HOURS",
        }}
        timezoneOptions={[]}
        security={{} as Props["security"]}
        connectedApps={[]}
        apiTokens={{} as Props["apiTokens"]}
      />
    </NextIntlClientProvider>
  );
}

const section = (name: string) => screen.getByRole("button", { name });

describe("SettingsWorkspace", () => {
  beforeEach(() => {
    search.current = "";
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
  });

  it("stays on security when finishing the setup changes the server's default", () => {
    const { rerender } = render(workspace("security"));
    rerender(workspace("profile"));

    expect(section("Security and sign-in")).toHaveAttribute("aria-current", "page");
  });

  it("follows the section in the url", () => {
    const { rerender } = render(workspace("profile"));
    search.current = "section=apiTokens";
    rerender(workspace("profile"));

    expect(section("API tokens")).toHaveAttribute("aria-current", "page");
  });
});
