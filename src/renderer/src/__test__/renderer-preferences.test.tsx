import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StrictMode, type ReactNode } from "react";
import { usePreferences } from "../hooks/usePreferences";

const key = "catalyst:preferences";
const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;

describe("renderer preferences", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

  test("hydrates existing preferences without rewriting storage on mount", () => {
    const saved = { console: { theme: "nord", fontSize: "large" }, enableMobileLink: true };
    localStorage.setItem(key, JSON.stringify(saved));
    const write = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(usePreferences, { wrapper });
    expect(result.current.loaded).toBe(true);
    expect(result.current.preferences).toEqual(saved);
    expect(write).not.toHaveBeenCalled();
  });

  test("persists one committed snapshot for batched updates in StrictMode", () => {
    const { result } = renderHook(usePreferences, { wrapper });
    const write = vi.spyOn(Storage.prototype, "setItem");
    act(() => {
      result.current.updateConsoleTheme("nord");
      result.current.updateConsoleFontSize("large");
      result.current.toggleMobileLink(true);
    });
    expect(result.current.preferences).toEqual({
      console: { theme: "nord", fontSize: "large" }, enableMobileLink: true
    });
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(result.current.preferences);
    expect(write).toHaveBeenCalledTimes(1);
  });

  test("a failed storage write does not break the preference UI", () => {
    const { result } = renderHook(usePreferences, { wrapper });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    act(() => result.current.updateConsoleTheme("dracula"));
    expect(result.current.preferences.console.theme).toBe("dracula");
  });
});
