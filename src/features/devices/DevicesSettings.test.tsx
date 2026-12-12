import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import native from "../../../src-tauri/src/devices.rs?raw";
import apiSource from "./devicesApi.ts?raw";
import * as api from "./devicesApi";
import { DevicesSettings } from "./DevicesSettings";

vi.mock("./devicesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  getDevices: vi.fn(),
  setDevicesAllowed: vi.fn(),
  setDevicesPort: vi.fn(),
  newPairingCode: vi.fn(),
  removeDevice: vi.fn(),
  onDevicesChanged: vi.fn(async () => () => {}),
}));

const listening: api.DevicesView = {
  allowed: true,
  port: 39_217,
  address: "192.168.0.10",
  code: "482913",
  pairingLocked: false,
  status: "listening",
  devices: [
    {
      id: "phone-1",
      name: "Galaxy S24",
      pairedAt: "2026-11-01T00:00:00Z",
      lastSeenAt: new Date(Date.now() - 120_000).toISOString(),
    },
    {
      id: "phone-2",
      name: "Pixel 8",
      pairedAt: "2026-11-01T00:00:00Z",
      lastSeenAt: new Date(Date.now() - 60_000).toISOString(),
      lastSyncedAt: new Date(Date.now() - 180_000).toISOString(),
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings > Devices", () => {
  it("shows where phones find this PC, the code they pair with, and the phones paired", async () => {
    vi.mocked(api.getDevices).mockResolvedValue(listening);
    vi.mocked(api.newPairingCode).mockResolvedValue({ ...listening, code: "105377" });
    vi.mocked(api.removeDevice).mockResolvedValue({ ...listening, devices: [] });
    render(<DevicesSettings />);

    expect(await screen.findByText("482 913")).toBeTruthy();
    expect(screen.getByText("192.168.0.10")).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByLabelText("Port") as HTMLInputElement).value).toBe("39217"),
    );
    await userEvent.click(screen.getByRole("button", { name: "New code" }));
    expect(await screen.findByText("105 377")).toBeTruthy();

    const phone = screen.getByText("Galaxy S24").closest(".settings-row") as HTMLElement;
    expect(phone.textContent).toContain("Last connected 2 minutes ago");
    // A phone that synced says when.
    const synced = screen.getByText("Pixel 8").closest(".settings-row") as HTMLElement;
    expect(synced.textContent).toContain("Last synced 3 minutes ago");
    expect(synced.textContent).not.toContain("Last connected");
    // Removing a phone asks first, as the phone's own Unpair does.
    await userEvent.click(within(phone).getByRole("button", { name: "Remove" }));
    let dialog = screen.getByRole("alertdialog", { name: "Unpair from Galaxy S24?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.removeDevice).not.toHaveBeenCalled();
    await userEvent.click(within(phone).getByRole("button", { name: "Remove" }));
    dialog = screen.getByRole("alertdialog", { name: "Unpair from Galaxy S24?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(api.removeDevice).toHaveBeenCalledWith("phone-1");
    expect(await screen.findByText("No phones paired")).toBeTruthy();
  });

  it("says when pairing stopped after too many wrong codes, until a new code", async () => {
    vi.mocked(api.getDevices).mockResolvedValue({ ...listening, code: null, pairingLocked: true });
    vi.mocked(api.newPairingCode).mockResolvedValue({ ...listening, code: "105377" });
    render(<DevicesSettings />);

    const row = (await screen.findByText("––– –––")).closest(".settings-row") as HTMLElement;
    expect(within(row).getByRole("status").textContent).toBe(
      "Pairing stopped after too many wrong codes. Press New code to pair a phone.",
    );
    await userEvent.click(within(row).getByRole("button", { name: "New code" }));
    expect(await screen.findByText("105 377")).toBeTruthy();
    expect(within(row).queryByRole("status")).toBeNull();
  });

  it("hides the code while phones may not connect, and says when the port is taken", async () => {
    vi.mocked(api.getDevices).mockResolvedValue({
      ...listening,
      allowed: false,
      code: null,
      status: "off",
    });
    vi.mocked(api.setDevicesAllowed).mockResolvedValue({
      ...listening,
      code: null,
      status: "portInUse",
    });
    // Native answers with the port it saved and now listens on.
    vi.mocked(api.setDevicesPort).mockResolvedValue({ ...listening, port: 40_000 });
    render(<DevicesSettings />);

    const allow = await screen.findByRole("switch", { name: "Allow phones to connect" });
    expect(screen.getByText("––– –––")).toBeTruthy();
    expect((screen.getByRole("button", { name: "New code" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await userEvent.click(allow);
    expect(api.setDevicesAllowed).toHaveBeenCalledWith(true);
    expect((await screen.findByRole("status")).textContent).toBe(
      "Port 39217 is in use by another app.",
    );

    const port = screen.getByLabelText("Port");
    await userEvent.clear(port);
    await userEvent.type(port, "40000{Enter}");
    expect(api.setDevicesPort).toHaveBeenCalledWith(40_000);
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(port).toHaveValue(40_000);
  });

  it("tries a port in use again on Enter, and shows the saved port after a failed save", async () => {
    const inUse = { ...listening, code: null, status: "portInUse" as const };
    vi.mocked(api.getDevices).mockResolvedValue(inUse);
    vi.mocked(api.setDevicesPort)
      .mockResolvedValueOnce(listening)
      .mockRejectedValueOnce(new Error("busy"));
    render(<DevicesSettings />);
    const port = await screen.findByLabelText("Port");
    await waitFor(() => expect(port).toHaveValue(39_217));
    // Leaving the field sends nothing; Enter on the same port starts listening again.
    port.focus();
    port.blur();
    expect(api.setDevicesPort).not.toHaveBeenCalled();
    await userEvent.type(port, "{Enter}");
    expect(api.setDevicesPort).toHaveBeenCalledWith(39_217);
    expect(await screen.findByText("482 913")).toBeTruthy();
    // Listening, the same port is not sent again.
    await userEvent.type(port, "{Enter}");
    expect(api.setDevicesPort).toHaveBeenCalledOnce();
    // A port native did not save goes back to the one it keeps.
    await userEvent.clear(port);
    await userEvent.type(port, "40000{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("The change could not be saved.");
    expect(port).toHaveValue(39_217);
  });

  it("shows a phone that pairs while the page is open, and stops listening on leaving", async () => {
    let changed: () => void = () => {};
    const unlisten = vi.fn();
    vi.mocked(api.onDevicesChanged).mockImplementationOnce(async (callback) => {
      changed = callback;
      return unlisten;
    });
    vi.mocked(api.getDevices).mockResolvedValueOnce({ ...listening, devices: [] });
    const { unmount } = render(<DevicesSettings />);
    expect(await screen.findByText("No phones paired")).toBeTruthy();

    vi.mocked(api.getDevices).mockResolvedValueOnce({
      ...listening,
      code: null,
      pairingLocked: true,
      devices: [listening.devices[0]],
    });
    await act(async () => changed());
    expect(await screen.findByText("Galaxy S24")).toBeTruthy();
    expect(screen.queryByText("No phones paired")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Pairing stopped after too many wrong codes. Press New code to pair a phone.",
    );

    unmount();
    await waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("says when the devices could not be read, and reads them again on Try again", async () => {
    vi.mocked(api.getDevices).mockRejectedValueOnce(new Error("read")).mockResolvedValue(listening);
    render(<DevicesSettings />);

    expect((await screen.findByRole("alert")).textContent).toBe("Devices could not be loaded.");
    expect(screen.queryByText("Galaxy S24")).toBeNull();
    // The card's list holds one row: the failure, with Try again on its right.
    expect(screen.queryByRole("switch")).toBeNull();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.closest(".settings-list > .settings-row")).not.toBeNull();
    await userEvent.click(retry);
    expect(await screen.findByText("Galaxy S24")).toBeTruthy();
    expect(screen.getByText("Pixel 8")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says when a change could not be saved, and keeps the setting as it was", async () => {
    vi.mocked(api.getDevices).mockResolvedValue({
      ...listening,
      allowed: false,
      code: null,
      status: "off",
    });
    vi.mocked(api.setDevicesAllowed).mockRejectedValueOnce(new Error("save"));
    render(<DevicesSettings />);

    const allow = await screen.findByRole("switch", { name: "Allow phones to connect" });
    await waitFor(() => expect(allow).not.toHaveAttribute("aria-disabled"));
    expect(allow.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(allow);
    expect(api.setDevicesAllowed).toHaveBeenCalledWith(true);
    expect((await screen.findByRole("alert")).textContent).toBe("The change could not be saved.");
    expect(allow.getAttribute("aria-checked")).toBe("false");
    expect(allow).not.toHaveAttribute("aria-disabled");
    // The page still shows the devices it read; only a failed read offers Try again.
    expect(screen.getByText("Galaxy S24")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("listens for the same event native code sends when phones change", () => {
    const event = native.match(/const DEVICES_EVENT: &str = "([^"]+)";/)?.[1];
    expect(event).toBe("devices-changed");
    expect(apiSource).toContain(`listen("${event}", changed)`);
  });
});
