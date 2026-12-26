// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PageControls } from "@/webview/components/history/QueryControls";

import { setupWebviewTest } from "@tests/webview/test-utils";

setupWebviewTest();

let container: HTMLDivElement;
const change = vi.fn();
beforeEach(() => {
  change.mockClear();
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

function show(offset: number, count: number, more: boolean, loading?: boolean) {
  const props = { offset, count, more, change };
  act(() =>
    render(h(PageControls, loading === undefined ? props : { ...props, loading }), container)
  );
}
const button = (at: number) => container.querySelectorAll("button")[at]!;
const buttons = () => [...container.querySelectorAll("button")].map((item) => item.textContent);

it("shows nothing for an empty list, which says so itself", () => {
  show(0, 0, false);
  expect(container.innerHTML).toBe("");
});

it("counts the rows of a single page without offering another", () => {
  show(0, 37, false);
  expect(container.textContent).toBe("1–37");
  expect(buttons()).toStrictEqual([]);
});

it("offers the next page while there is one, and the way back from a later page", () => {
  show(0, 100, true);
  expect(container.textContent).toContain("1–100");
  expect(buttons()).toStrictEqual(["previousPage", "nextPage"]);
  act(() => container.querySelectorAll("button")[1]!.click());
  expect(change).toHaveBeenLastCalledWith(100);

  show(100, 20, false);
  expect(container.textContent).toContain("101–120");
  act(() => container.querySelectorAll("button")[0]!.click());
  expect(change).toHaveBeenLastCalledWith(0);
});

it("keeps the way back from a page past the end", () => {
  show(100, 0, false);
  expect(buttons()).toStrictEqual(["previousPage", "nextPage"]);
});

describe("while a page loads", () => {
  it("keeps both buttons and the keyboard, but turns no further page", () => {
    show(0, 100, true);
    button(1).focus();
    show(100, 0, false, true);
    expect(container.textContent).toContain("101–");
    expect(document.activeElement).toBe(button(1));
    expect([button(0).disabled, button(1).disabled]).toEqual([false, false]);
    expect(button(1).getAttribute("aria-disabled")).toBe("true");
    act(() => button(1).click());
    act(() => button(0).click());
    expect(change).not.toHaveBeenCalled();

    show(100, 100, true, false);
    expect(document.activeElement).toBe(button(1));
    expect(button(1).hasAttribute("aria-disabled")).toBe(false);
    act(() => button(1).click());
    expect(change).toHaveBeenLastCalledWith(200);
  });

  it("stays on the way back to the first page, whose Previous is off", () => {
    show(100, 100, true);
    button(0).focus();
    show(0, 0, false, true);
    expect(buttons()).toStrictEqual(["previousPage", "nextPage"]);
    expect(button(0).disabled).toBe(true);
  });
});

describe("the keyboard at either end", () => {
  it("moves to the button that still turns the page", () => {
    show(100, 100, true);
    button(1).focus();
    show(200, 20, false);
    expect(document.activeElement).toBe(button(0));

    show(0, 100, true);
    expect(document.activeElement).toBe(button(1));
  });

  it("is left alone where it is elsewhere, or where no other page is left", () => {
    const outside = document.createElement("input");
    container.before(outside);
    outside.focus();
    show(200, 20, false);
    show(0, 100, true);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
