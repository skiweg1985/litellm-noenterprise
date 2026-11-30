import { fireEvent, renderWithProviders as render, screen } from "../../tests/test-utils";
import userEvent, { PointerEventsCheckLevel } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { CredentialItem } from "@/components/networking";

import ModelInfoEditForm, { perMillionToPerToken } from "./ModelInfoEditForm";

vi.mock("@/lib/http/chatgptSubscriptions", () => ({
  getSubscriptionAvailability: vi.fn().mockResolvedValue({
    model_id: "model-one", assignment_revision: "fixture", state: "eligible", checked_at: 1,
    cooldown_scope: "worker", members: [{ subscription_id: "subscription-one", state: "eligible" }],
  }),
  getSubscriptions: vi.fn().mockResolvedValue({
    accounts: [
      {
        account: "fixture",
        subscription_id: "subscription-one",
        display_name: "Development",
        token_valid: true,
        retired: false,
        deployment_ids: ["model-one"],
        available_models: { models: [{ slug: "example-model", name: "Example" }], missing: [] },
      },
    ],
    problems: [],
  }),
}));

vi.mock("@/components/networking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/networking")>();
  return {
    ...actual,
    vectorStoreListCall: vi.fn().mockResolvedValue({ data: [] }),
  };
});

const credentialsList: CredentialItem[] = [
  {
    credential_name: "openai-main",
    display_name: "Main OpenAI",
    credential_values: {},
    credential_info: { custom_llm_provider: "openai" },
  },
];

const renderForm = ({
  onSubmit = vi.fn().mockResolvedValue(undefined),
  isEditing = true,
  modelInfo = {} as Record<string, unknown>,
  litellmParams = { model: "gpt-4o" } as Record<string, unknown>,
} = {}) =>
  render(
    <ModelInfoEditForm
      localModelData={{
        model_name: "gpt-4o",
        litellm_params: litellmParams,
        model_info: modelInfo,
      }}
      modelData={{ model_info: {} }}
      teamAlias={null}
      accessToken="test-token"
      isEditing={isEditing}
      isSaving={false}
      isWildcardModel={false}
      ptuCostAttributionEnabled={false}
      showCacheControl={false}
      setShowCacheControl={vi.fn()}
      onCancel={vi.fn()}
      onSubmit={onSubmit}
      modelAccessGroups={[]}
      guardrailsList={[]}
      tagsList={{}}
      credentialsList={credentialsList}
      healthCheckModelOptions={[]}
      teams={[]}
    />,
  );

describe("perMillionToPerToken", () => {
  it.each([
    ["2.5", 0.0000025],
    [3, 0.000003],
    ["0", 0],
    ["", null],
    ["  ", null],
    [null, null],
    [undefined, null],
  ])("parses %j into %j per token", (perMillion, perToken) => {
    expect(perMillionToPerToken.parse(perMillion)).toBe(perToken);
  });

  it.each(["abc", "-1", -0.5, "Infinity", Number.NaN])("rejects %j", (perMillion) => {
    expect(perMillionToPerToken.safeParse(perMillion).success).toBe(false);
  });
});

describe("ModelInfoEditForm pricing fields", () => {
  const storedPrices = {
    model: "gpt-4o",
    input_cost_per_token: 0.000003,
    output_cost_per_token: 0.000015,
    cache_read_input_token_cost: 0.0000003,
  };

  it("hands the submit handler per-token prices, with null for a cleared field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderForm({ onSubmit, litellmParams: storedPrices });

    expect(screen.getByPlaceholderText("Enter input cost")).toHaveValue(3);
    fireEvent.change(screen.getByPlaceholderText("Enter input cost"), { target: { value: "2.5" } });
    fireEvent.change(screen.getByPlaceholderText("Enter output cost"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const [values, isFieldTouched] = onSubmit.mock.calls[0];
    const expectedPrices = {
      input_cost: 0.0000025,
      output_cost: null,
      cache_read_cost: 0.0000003,
      cache_write_cost: null,
    };
    expect(values).toMatchObject(expectedPrices);
    expect(isFieldTouched("input_cost")).toBe(true);
    expect(isFieldTouched("cache_read_cost")).toBe(false);
  });

  it("shows a field error and does not submit a negative price", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderForm({ onSubmit, litellmParams: storedPrices });

    fireEvent.change(screen.getByPlaceholderText("Enter output cost"), { target: { value: "-1" } });
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    expect(await screen.findByText("Enter a price of 0 or more")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Enter output cost")).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("ModelInfoEditForm existing-credentials picker", () => {
  it("shows the display name beside the credential name, searches by it, and submits the name", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderForm({ onSubmit });

    const picker = await screen.findByPlaceholderText("Select or search for existing credentials");
    await user.click(picker);

    const option = await screen.findByRole("option", { name: /openai-main/ });
    expect(option).toHaveTextContent("openai-main");
    expect(option).toHaveTextContent("Main OpenAI");

    await user.type(picker, "main openai");
    await user.click(await screen.findByRole("option", { name: /openai-main/ }));
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].litellm_credential_name).toBe("openai-main");
  });

  it("keeps the attached credential when the search text is emptied and only clears through None", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderForm({ onSubmit, litellmParams: { model: "gpt-4o", litellm_credential_name: "openai-main" } });

    const picker = await screen.findByPlaceholderText("Select or search for existing credentials");
    expect(picker).toHaveValue("Main OpenAI");
    await user.clear(picker);
    await user.tab();
    await user.click(screen.getByRole("button", { name: /save changes/i }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].litellm_credential_name).toBe("openai-main");

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "None" }));
    await user.click(screen.getByRole("button", { name: /save changes/i }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0].litellm_credential_name).toBeNull();
  });

  it("shows the attached credential's display name with its credential name beneath when not editing", () => {
    renderForm({ isEditing: false, litellmParams: { model: "gpt-4o", litellm_credential_name: "openai-main" } });

    expect(screen.getByText("Main OpenAI")).toBeInTheDocument();
    expect(screen.getByText("openai-main")).toBeInTheDocument();
  });

  it("shows the selected credential's name under the picker only when its label differs", async () => {
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderForm({ litellmParams: { model: "gpt-4o", litellm_credential_name: "openai-main" } });

    const picker = await screen.findByPlaceholderText("Select or search for existing credentials");
    expect(picker).toHaveValue("Main OpenAI");
    expect(screen.getByText("openai-main")).toBeInTheDocument();

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "None" }));
    expect(screen.queryByText("openai-main")).not.toBeInTheDocument();
  });

  it("falls back to the credential name, then Manual, when not editing", () => {
    const { unmount } = renderForm({
      isEditing: false,
      litellmParams: { model: "gpt-4o", litellm_credential_name: "not-listed" },
    });
    expect(screen.getAllByText("not-listed")).toHaveLength(1);
    unmount();

    renderForm({ isEditing: false });
    expect(screen.getByText("Manual")).toBeInTheDocument();
  });
});

it("shows a legacy subscription by deployment identity and submits its stable ID", async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderForm({
    onSubmit,
    modelInfo: { id: "model-one", db_model: true },
    litellmParams: { model: "chatgpt/example-model" },
  });
  const picker = await screen.findByRole("combobox", { name: "ChatGPT subscription" });
  await screen.findByText("Fixed subscription: requests use only this account.");
  expect(picker).toHaveValue("Development");
  expect(screen.queryByText("Existing Credentials")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ subscription_id: "subscription-one" }),
    expect.any(Function),
  );
});

it("loads and edits reserve order without collapsing the saved assignment to fixed mode", async () => {
  const { getSubscriptions } = await import("@/lib/http/chatgptSubscriptions");
  const { testQueryClient } = await import("../../tests/test-utils");
  testQueryClient.clear();
  vi.mocked(getSubscriptions).mockResolvedValue({ accounts: [
    { account: "first", subscription_id: "first", display_name: "Primary", token_valid: true, retired: false, available_models: { models: [{ slug: "example-model", name: "Example" }], missing: [] } },
    { account: "second", subscription_id: "second", display_name: "Reserve", token_valid: true, retired: false, available_models: { models: [{ slug: "example-model", name: "Example" }], missing: [] } },
  ], problems: [] } as never);
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderForm({ onSubmit,
    modelInfo: { id: "parent-model", db_model: true, subscription_assignment: { mode: "priority", subscription_ids: ["first", "second"], revision: "saved-revision" } },
    litellmParams: { model: "chatgpt/example-model", timeout: 20 },
  });
  expect(await screen.findByRole("combobox", { name: "Subscription routing mode" })).toHaveTextContent("Preferred subscription with reserves");
  await userEvent.click(await screen.findByRole("button", { name: "Move Reserve up" }));
  await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ subscription_selection: { mode: "priority", subscription_ids: ["second", "first"] }, timeout: 20 }), expect.any(Function));
});
