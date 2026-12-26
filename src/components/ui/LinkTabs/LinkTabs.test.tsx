import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LinkTabs } from ".";

const status = vi.hoisted(() => ({ pending: false }));
vi.mock("next/link", async (original) => ({
  ...(await original<typeof import("next/link")>()),
  useLinkStatus: () => status,
}));

const show = () =>
  render(
    <LinkTabs label="Reports" items={[{ id: "a", label: "Hours", href: "/time" }]} current="a" />,
  );

describe("LinkTabs", () => {
  beforeEach(() => {
    status.pending = false;
  });

  it("marks nothing as loading while no page is on the way", () => {
    const { container } = show();
    expect(container.querySelector("[data-pending]")).toBeNull();
  });

  it("marks a tab whose page is on the way, and keeps its name", () => {
    status.pending = true;
    const { container } = show();
    expect(container.querySelector("[data-pending]")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Hours" })).toBeInTheDocument();
  });

  it("draws the line in the colour of the text, so it shows on the open tab too", () => {
    status.pending = true;
    const { container } = show();
    expect(screen.getByRole("link", { current: "page" })).toHaveClass("bg-primary");
    expect(container.querySelector("[data-pending] > span")).toHaveClass("bg-current");
  });
});
