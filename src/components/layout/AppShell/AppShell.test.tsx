import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { push, signOut } = vi.hoisted(() => ({ push: vi.fn(), signOut: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));

vi.mock("@/src/lib/auth-client", () => ({ authClient: { signOut } }));

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import { readRecent, rememberRecent } from "@/src/lib/recent-items";
import { useRegisterCommands } from "../CommandRegistry";
import { ShellAttentionProvider } from "../ShellAttentionProvider";
import { ThemeProvider } from "../ThemeProvider";
import { AppShell } from ".";
import type { AppShellProps, AppShellTimer } from ".";

function renderShell({
  current = "dashboard",
  locale = "en",
  profile,
  timer,
  onStopTimer,
  onUserAction,
  peopleAttention = false,
  memberId,
  pageHeading,
  children = <p>content</p>,
}: {
  current?: AppShellProps["current"];
  pageHeading?: AppShellProps["pageHeading"];
  locale?: "en" | "hu";
  profile?: "employee" | "contractor";
  timer?: AppShellTimer | null;
  onStopTimer?: () => Promise<{ status: "success"; message: string }>;
  onUserAction?: (actionId: string) => void;
  peopleAttention?: boolean;
  memberId?: string;
  children?: ReactNode;
} = {}) {
  const messages = locale === "hu" ? hu : en;

  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <ThemeProvider>
        <ShellAttentionProvider attention={{ people: peopleAttention }}>
          <AppShell
            current={current}
            pageHeading={pageHeading}
            role="admin"
            profile={profile}
            timer={timer}
            onStopTimer={onStopTimer}
            onUserAction={onUserAction}
            user={memberId ? { id: memberId, name: "Varga David" } : undefined}
          >
            {children}
          </AppShell>
        </ShellAttentionProvider>
      </ThemeProvider>
    </NextIntlClientProvider>,
  );
}

const runningTimer: AppShellTimer = {
  description: "Refactor the invoice export",
  projectName: "Acme Portal",
  projectColor: "#4dd6c1",
  startedAt: new Date().toISOString(),
};

describe("AppShell theme control placement", () => {
  it("puts the theme control in the desktop header next to the language toggle", () => {
    renderShell();

    const languageToggle = screen.getByRole("radiogroup", { name: "Language" });
    const cluster = languageToggle.parentElement as HTMLElement;

    expect(within(cluster).getByRole("button", { name: "Theme" })).toBeInTheDocument();
    expect(languageToggle.nextElementSibling).toHaveAccessibleName("Theme");
  });

  it("puts language and theme in the mobile drawer footer", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: "Open navigation" }));

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByRole("radiogroup", { name: "Language" })).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "Theme" })).toBeInTheDocument();
  });
});

describe("AppShell account menu", () => {
  it("keeps notifications available in the mobile header", () => {
    renderShell();

    const notificationTrigger = screen.getByRole("button", { name: "Notifications" });

    expect(notificationTrigger.closest(".hidden")).toBeNull();
  });

  it("names the account menu by what it shows, then by what it is", () => {
    renderShell();

    // WCAG 2.5.3, label in name: a speech-input user says the name printed on the button, so it
    // has to be part of the accessible name. jsdom applies no layout, so the parts run together.
    expect(screen.getByRole("button", { name: /User menu$/ })).toHaveAccessibleName(
      /^Varga David\s*Admin\s*User menu$/,
    );
  });

  it("names the account menu in Hungarian", () => {
    renderShell({ locale: "hu" });

    expect(screen.getByRole("button", { name: /^Varga David.*Felhasználói menü$/ })).toBeVisible();
  });

  it("keeps account actions available from the mobile header", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: /User menu$/ }));

    expect(await screen.findByText("My rates")).toBeInTheDocument();
    expect(screen.getByText("Profile and settings")).toBeInTheDocument();
    expect(screen.getByText("Sign out")).toBeInTheDocument();
  });

  it("separates sign out from the navigational actions with a divider", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: /User menu$/ }));

    const signOut = await screen.findByRole("menuitem", { name: "Sign out" });
    const settings = screen.getByRole("menuitem", { name: "Profile and settings" });

    expect(settings.nextElementSibling).toHaveAttribute("role", "separator");
    expect(settings.nextElementSibling).toBe(signOut.previousElementSibling);
  });

  it("asks before signing out instead of firing on the first click", async () => {
    const user = userEvent.setup();
    const onUserAction = vi.fn();
    renderShell({ onUserAction });

    await user.click(screen.getByRole("button", { name: /User menu$/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByText("Sign out?")).toBeInTheDocument();
    expect(onUserAction).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Sign out" }));

    expect(onUserAction).toHaveBeenCalledWith("sign-out");
  });

  it("keeps the session when the confirmation is dismissed", async () => {
    const user = userEvent.setup();
    const onUserAction = vi.fn();
    renderShell({ onUserAction });

    await user.click(screen.getByRole("button", { name: /User menu$/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Stay signed in" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onUserAction).not.toHaveBeenCalled();
  });
});

describe("AppShell attention badge", () => {
  it("marks only People, in the open and in the collapsed sidebar", async () => {
    const user = userEvent.setup();
    renderShell({ peopleAttention: true });

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    const name = /^People\s*, inactive members need a decision$/;
    expect(within(nav).getByRole("link", { name })).toHaveTextContent("!");
    expect(within(nav).getAllByText("!")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(within(nav).getByRole("link", { name })).toHaveTextContent("!");
  });

  it("shows nothing when nobody waits", () => {
    renderShell();
    expect(screen.getAllByRole("link", { name: "People" })).not.toHaveLength(0);
    expect(screen.queryByText("!")).not.toBeInTheDocument();
  });
});

describe("AppShell page scope", () => {
  it.each<{
    current: AppShellProps["current"];
    profile?: "employee" | "contractor";
    expected: string;
  }>([
    { current: "review", expected: "Admin" },
    { current: "reports", expected: "Admin" },
    { current: "dashboard", expected: "Everyone" },
    { current: "time", expected: "Everyone" },
    { current: "timesheets", profile: "contractor", expected: "Contractor" },
    { current: "payslips", profile: "employee", expected: "Employee" },
  ])("shows $expected for the $current page", ({ current, profile, expected }) => {
    renderShell({ current, profile });

    expect(screen.getByTestId("app-shell-page-scope")).toHaveTextContent(expected);
  });

  it("uses the localized page scope", () => {
    renderShell({ current: "dashboard", locale: "hu" });
    expect(screen.getByTestId("app-shell-page-scope")).toHaveTextContent("Mindenki");
  });
});

describe("AppShell page title", () => {
  it.each<{ current: AppShellProps["current"]; title: string }>([
    { current: "dashboard", title: "Dashboard" },
    { current: "rates", title: "Rates and pay" },
    { current: "my-rates", title: "My rates" },
    { current: "notifications", title: "Notifications" },
    { current: "settings", title: "Settings" },
    { current: "help", title: "Help" },
  ])("names the $current page in the only h1", ({ current, title }) => {
    renderShell({ current });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title);
  });

  it("leaves the h1 to a body that names the page", () => {
    renderShell({ current: "people", pageHeading: "body", children: <h1>Sample Person</h1> });

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Sample Person");
    expect(screen.getByRole("banner")).toHaveTextContent("People");
  });
});

describe("AppShell running timer", () => {
  it("renders no pill when nothing supplies a timer", () => {
    // The shell is rendered bare here on purpose: without a RunningTimerProvider above it,
    // `useRunningTimer` has to fall back rather than throw, or every story breaks too.
    renderShell();

    expect(screen.queryByRole("button", { name: "Stop timer" })).not.toBeInTheDocument();
  });

  it("keeps the running timer reachable in the mobile header", () => {
    renderShell({ timer: runningTimer });

    const pill = screen.getByRole("button", { name: "Open time tracking" });

    expect(pill).toBeInTheDocument();
    // The desktop-only control cluster is `hidden md:flex`; a running timer must not be inside it.
    expect(pill.closest(".hidden")).toBeNull();
  });

  it("stops the timer through the supplied handler", async () => {
    const user = userEvent.setup();
    const onStopTimer = vi.fn().mockResolvedValue({ status: "success" as const, message: "" });
    renderShell({ timer: runningTimer, onStopTimer });

    await user.click(screen.getByRole("button", { name: "Stop timer" }));

    expect(onStopTimer).toHaveBeenCalledTimes(1);
  });

  it("disables stopping when nothing can act on it", () => {
    renderShell({ timer: runningTimer });

    expect(screen.getByRole("button", { name: "Stop timer" })).toBeDisabled();
  });
});

/* jsdom reports no platform, so the shell takes the Ctrl form here. */
describe("AppShell command palette", () => {
  beforeAll(() => {
    // cmdk scrolls the selected row into view; jsdom has no layout to scroll.
    Element.prototype.scrollIntoView = vi.fn();
  });
  const respondWith = (groups: unknown[]) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ groups }) })),
    );
  beforeEach(() => {
    push.mockClear();
    respondWith([]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const chord = "{Control>}k{/Control}";

  it("opens from the header, by the pill or by the phone's search button", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: /^Jump anywhere/ }));
    expect(await screen.findByRole("combobox")).toHaveFocus();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Open search" }));
    expect(await screen.findByRole("combobox")).toBeInTheDocument();
  });

  it("opens with the shortcut while typing in a field, and closes with it again", async () => {
    const user = userEvent.setup();
    renderShell({ children: <input aria-label="Note" /> });

    const note = screen.getByRole("textbox", { name: "Note" });
    await user.click(note);
    await user.keyboard(chord);
    expect(await screen.findByRole("dialog", { name: "Jump anywhere" })).toBeInTheDocument();

    await user.keyboard(chord);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(note).toHaveFocus());
  });

  it("stays shut over another dialog", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    await screen.findByRole("dialog");
    await user.keyboard(chord);

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Jump anywhere" })).not.toBeInTheDocument();
  });

  it("stays shut over a dialog that is not Radix's", async () => {
    const user = userEvent.setup();
    renderShell({ children: <div role="dialog" aria-modal="true" aria-label="New time entry" /> });

    await user.keyboard(chord);

    expect(screen.queryByRole("dialog", { name: "Jump anywhere" })).not.toBeInTheDocument();
  });

  it("goes to a page found by its Hungarian name in the English app", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "oradij{Enter}");

    expect(push).toHaveBeenCalledWith("/admin/rates");
  });

  it("opens a record the data search found", async () => {
    const user = userEvent.setup();
    respondWith([
      {
        type: "person",
        total: 1,
        moreHref: null,
        items: [{ id: "1", title: "Lena Varga", href: "/admin/people/1" }],
      },
    ]);
    renderShell();

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "varga");
    await user.click(await screen.findByRole("option", { name: "Lena Varga" }));

    expect(push).toHaveBeenCalledWith("/admin/people/1");
  });

  it("offers what was opened before, on top and selected, to that member only", async () => {
    const user = userEvent.setup();
    const lena = { id: "1", title: "Lena Varga", href: "/admin/people/1" };
    respondWith([{ type: "person", total: 1, moreHref: null, items: [lena] }]);
    const { unmount } = renderShell({ memberId: "me" });

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "varga");
    await user.click(await screen.findByRole("option", { name: "Lena Varga" }));
    expect(JSON.stringify({ ...localStorage })).not.toContain("Lena");

    const respondWithRecords = vi.fn(async () => ({
      ok: true,
      json: async () => ({ records: [{ type: "person", ...lena, title: "Lena Kiss" }] }),
    }));
    vi.stubGlobal("fetch", respondWithRecords);
    await user.keyboard(chord);
    // The name of today, not the one it was opened by.
    const row = await screen.findByRole("option", { name: "Lena Kiss People" });
    expect(screen.getAllByRole("option")[0]).toBe(row);
    await waitFor(() => expect(row).toHaveAttribute("aria-selected", "true"));
    await user.keyboard("{Escape}");
    unmount();

    respondWithRecords.mockClear();
    renderShell({ memberId: "somebody-else" });
    await user.keyboard(chord);
    expect(await screen.findByRole("option", { name: "New entry" })).toBeInTheDocument();
    expect(respondWithRecords).not.toHaveBeenCalledWith("/api/search", expect.anything());
  });

  it("forgets what was opened on signing out", async () => {
    const user = userEvent.setup();
    rememberRecent("me", { type: "person", id: "1" });
    // Never answers: the redirect after it is not something jsdom can do.
    signOut.mockReturnValue(new Promise(() => {}));
    renderShell({ memberId: "me" });

    await user.click(screen.getByRole("button", { name: /User menu$/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign out" }),
    );

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(readRecent("me")).toEqual([]);
  });

  it("asks before signing out", async () => {
    const user = userEvent.setup();
    const onUserAction = vi.fn();
    renderShell({ onUserAction });

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "sign out{Enter}");

    const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
    expect(onUserAction).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Sign out" }));
    expect(onUserAction).toHaveBeenCalledWith("sign-out");
  });

  it("stops the running timer in place", async () => {
    const user = userEvent.setup();
    const onStopTimer = vi.fn().mockResolvedValue({ status: "success" as const, message: "" });
    renderShell({ timer: runningTimer, onStopTimer });

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "stop timer{Enter}");

    expect(onStopTimer).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("lists the page's own commands first and lets them replace the shell's", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    function Page() {
      useRegisterCommands([{ id: "new-entry", label: "New entry here", group: "This page", run }]);
      return null;
    }
    renderShell({ children: <Page /> });

    await user.keyboard(chord);
    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveAccessibleName("New entry here");
    expect(screen.queryByRole("option", { name: "New entry" })).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lets the page do a shell command itself, under the shell's own name", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const run = vi.fn();
    function Page() {
      useRegisterCommands([{ id: "settings:preferences", run }]);
      return null;
    }
    renderShell({ children: <Page /> });

    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "settings preferences{Enter}");
    expect(run).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();

    // A new tab has no such page yet, so it gets the link.
    await user.keyboard(chord);
    await user.type(await screen.findByRole("combobox"), "settings preferences");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(run).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("/settings?section=preferences", "_blank", "noopener");
    open.mockRestore();
  });
});
