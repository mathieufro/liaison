// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The shared kit's DOM behaviour. Runs under vitest + jsdom (the `app-ui-ui`
// suite); the include pattern is `*.vitest.tsx` so the bun half of the
// workspace cannot discover a Solid component test it cannot transform.
//
// A gestalt walk of the Ads app at phone width read "Dashboard" twice down
// the screen: once in the kernel shell's phone header bar, once in the pane's
// own PageHeader right under it. Every first party app builds its header
// here, so this is where the phone rule is pinned.
import { cleanup, render, screen } from "@solidjs/testing-library"
import { afterEach, describe, expect, it } from "vitest"
import { Button, PageHeader, Segmented } from "./kit"

/** The shell's phone tier is `max-sm` (below 640px) in the same Tailwind
 *  scale the kernel builds these classes from. */
const PHONE_HIDDEN = "max-sm:hidden"

describe("PageHeader at phone width", () => {
  afterEach(cleanup)

  it("hides the pane title the phone header already shows", () => {
    render(() => <PageHeader title="Dashboard" testid="ads-header" />)
    const titleGroup = screen.getByTestId("ads-header").querySelector("[data-page-title]")

    expect(titleGroup).not.toBeNull()
    expect(titleGroup?.className).toContain(PHONE_HIDDEN)
  })

  it("gets a title-only header out of the way instead of leaving an empty bar", () => {
    render(() => <PageHeader title="Dashboard" subtitle="Spend at a glance" testid="ads-header" />)
    const header = screen.getByTestId("ads-header")

    expect(header.getAttribute("data-phone-header")).toBe("hidden")
    expect(header.className).toContain(PHONE_HIDDEN)
  })

  it("keeps a header that carries actions, because those have nowhere else to go", () => {
    render(() => (
      <PageHeader
        title="Campaigns"
        testid="ads-header"
        actions={
          <button type="button" data-testid="ads-action">
            New
          </button>
        }
      />
    ))
    const header = screen.getByTestId("ads-header")

    expect(header.getAttribute("data-phone-header")).toBe("actions")
    expect(header.className).not.toContain(PHONE_HIDDEN)
    expect(screen.getByTestId("ads-action")).toBeTruthy()
    // The bar stays, the duplicated title still does not.
    expect(header.querySelector("[data-page-title]")?.className).toContain(PHONE_HIDDEN)
  })

  it("still renders the title for a desktop reader", () => {
    render(() => <PageHeader title="Dashboard" count={3} testid="ads-header" />)

    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy()
    expect(screen.getByText("3")).toBeTruthy()
  })
})

// A walk of the Invoicing "Received" list on a phone found its seven status
// filters running past the screen edge ("Rejected" cut, the rest unreachable)
// and "In dispute" broken over two lines.
describe("Segmented at phone width", () => {
  afterEach(cleanup)

  it("scrolls within the screen and keeps each option on one line", () => {
    render(() => (
      <Segmented
        testidPrefix="f"
        ariaLabel="Status"
        value="all"
        onChange={() => {}}
        options={[
          { value: "all", label: "All" },
          { value: "dispute", label: "In dispute" },
        ]}
      />
    ))
    const group = screen.getByRole("group", { name: "Status" })
    expect(group.className).toContain("max-w-full")
    expect(group.className).toContain("overflow-x-auto")
    const option = screen.getByTestId("f-dispute")
    expect(option.className).toContain("whitespace-nowrap")
    expect(option.className).toContain("shrink-0")
  })
})

describe("Button disabled state", () => {
  // A disabled primary only faded to 50%: on the dark theme's light accent that still read as an
  // active filled button. It now drops the accent fill for the theme's muted surface and text.
  it("a disabled primary drops the accent fill for muted tokens, and does not light up on hover", () => {
    render(() => (
      <Button variant="primary" disabled testid="p">
        Ship
      </Button>
    ))
    const cls = screen.getByTestId("p").className
    expect(cls).toContain("disabled:bg-surface-active")
    expect(cls).toContain("disabled:text-text-tertiary")
    expect(cls).toContain("enabled:hover:bg-accent-hover")
    expect(cls).not.toMatch(/(^|\s)hover:bg-accent-hover/)
    expect(cls).not.toContain("disabled:opacity-50")
  })

  it("the other variants keep their faded disabled state", () => {
    for (const variant of ["secondary", "ghost", "danger"] as const) {
      render(() => (
        <Button variant={variant} disabled testid={variant}>
          x
        </Button>
      ))
      const cls = screen.getByTestId(variant).className
      expect(cls).toContain("disabled:opacity-50")
      expect(cls).not.toContain("disabled:bg-surface-active")
    }
  })
})
