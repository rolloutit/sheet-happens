import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { Button } from "@/src/components/ui/Button";
import { HolidayGift } from ".";
import type { HolidayGiftProps } from "./HolidayGift.types";

const hu = {
  wrapped: {
    eyebrow: "Balázs és Claude üzeni",
    title: "Kitti, ez a csomag neked szól",
    body: "Valami, amit kértél, piros masniba kötve. Bontsd ki!",
    unwrapLabel: "Kibontom",
  },
  gift: {
    title: "Az orvosi igazolások mostantól maguktól jönnek",
    body: "A platform szól a kollégáknak, összegyűjti az igazolásokat, és egy gombbal elküldi őket a könyvelőnek.",
    highlights: [
      "Múltbeli betegszabadság is rögzíthető, igazolással együtt",
      "Automatikus emlékeztető, amíg fel nem töltik",
      "A vezérlőpulton látod, hány igazolás hiányzik",
      "A hónap igazolásai egy zipben",
      "Küldés a könyvelőnek, szerkeszthető sablonnal",
    ],
    signature: "Boldog karácsonyt! – Balázs és Claude",
  },
  closeLabel: "Bezárás",
} satisfies Partial<HolidayGiftProps>;

/** The dialog is controlled, so each story owns its open state the way a page would. */
function Controlled(props: HolidayGiftProps) {
  const [open, setOpen] = useState(props.open);
  return (
    <>
      <Button variant="soft" onClick={() => setOpen(true)}>
        Open gift
      </Button>
      <HolidayGift
        {...props}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          props.onOpenChange(next);
        }}
      />
    </>
  );
}

const meta = {
  title: "Sheet/HolidayGift",
  component: HolidayGift,
  render: (args) => <Controlled {...args} />,
  globals: { theme: "dark", locale: "hu" },
  args: {
    ...hu,
    open: true,
    onOpenChange: fn(),
    onUnwrap: fn(),
    actions: (
      <>
        <Button variant="soft">E-mail sablon</Button>
        <Button variant="primary">Megnézem</Button>
      </>
    ),
  },
  argTypes: {
    figures: { control: "inline-radio", options: ["falling", "still"] },
    defaultState: { control: "inline-radio", options: ["wrapped", "unwrapped"] },
  },
} satisfies Meta<typeof HolidayGift>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Wrapped: Story = {
  play: async ({ args }) => {
    const dialog = await screen.findByRole("dialog", { name: /ez a csomag neked szól/i });
    await expect(screen.getByTestId("holiday-gift-figures")).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Kibontom" }));

    await expect(args.onUnwrap).toHaveBeenCalledTimes(1);
    await expect(
      await screen.findByRole("dialog", { name: /maguktól jönnek/i }),
    ).toBeInTheDocument();
    await expect(screen.getByText(/egy zipben/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // Opening it again starts from the wrapped box: a replay is unwrapped anew.
    await userEvent.click(screen.getByRole("button", { name: "Open gift" }));
    await expect(await screen.findByRole("button", { name: "Kibontom" })).toBeInTheDocument();
  },
};

export const Unwrapped: Story = {
  globals: { theme: "light", locale: "hu" },
  args: { defaultState: "unwrapped" },
};

export const StillScreen: Story = {
  args: { figures: "still" },
  play: async () => {
    await screen.findByRole("dialog");
    await expect(screen.queryByTestId("holiday-gift-figures")).not.toBeInTheDocument();
  },
};

export const Mobile: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
  args: { defaultState: "unwrapped" },
};

export const English: Story = {
  globals: { theme: "light", locale: "en" },
  args: {
    wrapped: {
      eyebrow: "From Balázs and Claude",
      title: "Kitti, this one is for you",
      body: "Something you asked for, tied with a red bow. Open it!",
      unwrapLabel: "Unwrap",
    },
    gift: {
      title: "Sick notes now collect themselves",
      body: "The platform reminds people, gathers the notes and sends them to the accountant in one click.",
      highlights: ["Past sick leave with its note", "Reminders until it is uploaded"],
      signature: "Merry Christmas! – Balázs and Claude",
    },
    closeLabel: "Close",
  },
};
