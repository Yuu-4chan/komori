import { getConfig } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Waits until the callback stops throwing, as `vi.waitFor` does, with Testing Library's budget
 * (`asyncUtilTimeout`, set in `setup.ts`): a busy machine gives every wait in a test the same
 * time, and each still returns as soon as its check passes.
 */
export function waitUntil<T>(callback: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(callback, { timeout: getConfig().asyncUtilTimeout, interval: 50 });
}
