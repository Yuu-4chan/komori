import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { SegmentedControl } from "./SegmentedControl";

it("is one look for text and icon choices, an icon choice named and titled by its label", () => {
  const onChange = vi.fn();
  render(
    <SegmentedControl
      className="segmented-control--toolbar"
      label="Layout"
      onChange={onChange}
      options={[
        { value: "grid", label: "Grid", icon: <svg aria-hidden="true" /> },
        { value: "list", label: "List", icon: <svg aria-hidden="true" /> },
      ]}
      value="grid"
    />,
  );
  const group = screen.getByRole("group", { name: "Layout" });
  expect(group).toHaveClass("segmented-control", "segmented-control--toolbar");
  expect(screen.getByRole("button", { name: "Grid" })).toHaveAttribute("aria-pressed", "true");
  const list = screen.getByRole("button", { name: "List" });
  expect(list).toHaveAttribute("title", "List");
  expect(list).toHaveTextContent("");
  fireEvent.click(list);
  expect(onChange).toHaveBeenCalledWith("list");
});
