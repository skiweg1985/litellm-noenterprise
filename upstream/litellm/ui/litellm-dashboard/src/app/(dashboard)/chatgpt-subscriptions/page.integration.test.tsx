import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Page from "./page";
import { ApiError } from "@/lib/http/client";
import type { SubscriptionAccount } from "@/lib/http/chatgptSubscriptions";
import { getBulkAssignments, saveBulkAssignments } from "@/lib/http/subscriptionBulk";

vi.mock("@/lib/http/subscriptionBulk", () => ({ getBulkAssignments: vi.fn(), saveBulkAssignments: vi.fn() }));

const { auth, getSubscriptions, updateSubscription, createSubscription, renameSubscription } = vi.hoisted(() => ({
  auth: {
    accessToken: "oidc-browser-session",
    userId: "test-admin",
    userRole: "proxy_admin",
    isAuthorized: true,
    isLoading: false,
  },
  getSubscriptions: vi.fn(),
  updateSubscription: vi.fn(),
  createSubscription: vi.fn(),
  renameSubscription: vi.fn(),
}));
vi.mock("@/app/(dashboard)/hooks/useAuthorized", () => ({ default: () => auth }));
vi.mock("@/lib/http/chatgptSubscriptions", () => ({
  getSubscriptions,
  updateSubscription,
  createSubscription,
  renameSubscription,
}));

function account(overrides: Partial<SubscriptionAccount> = {}): SubscriptionAccount {
  return {
    account: "primary",
    subscription_id: "subscription-primary",
    display_name: "primary",
    connection_revision: "revision-primary",
    retired: false,
    state: "ok",
    token_valid: true,
    token_expires_at: null,
    last_refresh_at: null,
    auto_login: false,
    email: "current@example.test",
    credentials: ["subscription-credential"],
    models: ["example-model"],
    requests_24h: 4,
    quota: {
      limits: [
        {
          id: "codex",
          allowed: true,
          primary: { remaining_percent: 75, window_seconds: 18000, reset_at: null },
          secondary: null,
        },
      ],
    },
    available_models: {
      models: [
        { slug: "example-model", name: "Example model", configured: false, context_window: null, reasoning: [] },
      ],
      missing: [],
    },
    ...overrides,
  };
}

const clients: QueryClient[] = [];
function mount(searchParams = "") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <NuqsTestingAdapter searchParams={searchParams} hasMemory>
        <Page />
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  );
}

async function chooseAction(user: ReturnType<typeof userEvent.setup>, action: string) {
  await user.click(await screen.findByRole("button", { name: "More actions for primary" }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

const policyPut = vi.fn();
function stubSettings() {
  let access = { teams: [] as string[], users: ["removed"] };
  let policy = { enabled: true, primary_threshold: 60, secondary_threshold: 80 };
  policyPut.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname;
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        policyPut(path, body);
        if (path.endsWith("/access")) access = body;
        else policy = body;
      }
      switch (path) {
        case "/chatgpt/api/accounts/primary/access":
          return Response.json(access);
        case "/chatgpt/api/accounts/primary/fair-use":
          return Response.json(policy);
        case "/chatgpt/api/fair-use/status":
          return Response.json({
            accounts: [
              {
                account: "primary",
                display_name: "primary",
                enabled: policy.enabled,
                access,
                unknown_ids: { users: ["removed"] },
                windows: [
                  { id: "primary", name: "5-hour", threshold: policy.primary_threshold },
                  { id: "secondary", name: "weekly", threshold: policy.secondary_threshold },
                ],
              },
            ],
          });
        case "/user/list":
          return Response.json({
            users: [{ user_id: "alex", user_email: "alex@example.test" }],
            page: 1,
            total_pages: 1,
          });
        case "/v2/team/list":
          return Response.json({ teams: [{ team_id: "eng", team_alias: "Engineering" }], page: 1, total_pages: 1 });
        default:
          throw new Error("Unexpected request " + path);
      }
    }),
  );
}

describe("ChatGPT subscription management", () => {
  beforeEach(() => {
    stubSettings();
    auth.userRole = "proxy_admin";
    auth.isAuthorized = true;
    auth.isLoading = false;
    getSubscriptions.mockReset().mockResolvedValue({ accounts: [account()], problems: [] });
    updateSubscription.mockReset().mockResolvedValue(account());
    createSubscription.mockReset().mockResolvedValue(account());
    renameSubscription.mockReset().mockResolvedValue(account());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    clients.splice(0).forEach((client) => client.clear());
  });

  it("adds named teams and users and removes unknown grants", async () => {
    const actor = userEvent.setup();
    mount();
    await actor.click(await screen.findByRole("button", { name: "Edit access" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Edit access" }));
    await actor.click(await dialog.findByRole("button", { name: "Remove Unknown user · removed" }));
    expect(dialog.getByText("Everyone")).toBeVisible();
    await actor.click(dialog.getByRole("combobox", { name: "Add team" }));
    await actor.click(await screen.findByRole("option", { name: "Engineering" }));
    await actor.click(dialog.getByRole("combobox", { name: "Add user" }));
    await actor.click(await screen.findByRole("option", { name: "alex@example.test" }));
    await actor.click(dialog.getByRole("button", { name: "Save access" }));
    expect(await screen.findByText("1 team · 1 user")).toBeVisible();
    expect(policyPut).toHaveBeenCalledWith("/chatgpt/api/accounts/primary/access", { teams: ["eng"], users: ["alex"] });
  });

  it("saves the switch and both fair-use thresholds", async () => {
    const actor = userEvent.setup();
    mount();
    await actor.click(await screen.findByRole("button", { name: "Edit fair use" }));
    await actor.click(await screen.findByRole("switch", { name: "Enable fair use" }));
    fireEvent.change(screen.getByRole("spinbutton", { name: "5-hour window (%)" }), { target: { value: "55" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Weekly window (%)" }), { target: { value: "90" } });
    await actor.click(screen.getByRole("button", { name: "Save fair use" }));
    expect(await screen.findByText("Off · limits from 55% (5-hour), 90% (weekly)")).toBeVisible();
    expect(policyPut).toHaveBeenCalledWith("/chatgpt/api/accounts/primary/fair-use", {
      enabled: false,
      primary_threshold: 55,
      secondary_threshold: 90,
    });
  });

  it("offers an optional model review after connection without automatically saving assignments", async () => {
    vi.mocked(getBulkAssignments).mockResolvedValue({
      subscription_id: "subscription-primary",
      display_name: "primary",
      models: [],
    });
    vi.mocked(saveBulkAssignments).mockReset();
    getSubscriptions.mockResolvedValue({
      accounts: [account({ token_valid: false, state: "logged_out" })],
      problems: [],
    });
    mount();
    await screen.findByRole("region", { name: "Subscription primary" });
    expect(screen.queryByRole("button", { name: "Assign to models" })).not.toBeInTheDocument();
    getSubscriptions.mockResolvedValue({ accounts: [account()], problems: [] });
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    fireEvent.click(await screen.findByRole("button", { name: "Assign to models" }));
    expect(await screen.findByRole("dialog", { name: "Assign primary to models" })).toBeVisible();
    expect(saveBulkAssignments).not.toHaveBeenCalled();
  });

  it("links an available model to the native form with its subscription preselected", async () => {
    getSubscriptions.mockResolvedValue({
      accounts: [account({ subscription_id: "a28c114f-05bb-4b71-af6f-e114be7c5f36" })],
      problems: [],
    });
    mount();
    expect(await screen.findByRole("link", { name: "Add model example-model" })).toHaveAttribute(
      "href",
      "/ui/models-and-endpoints?tab=add&subscription=a28c114f-05bb-4b71-af6f-e114be7c5f36&subscription_model=example-model",
    );
  });

  it("reviews only the chosen model, then refreshes the card after confirmation", async () => {
    const user = userEvent.setup();
    const item = account();
    const usage = { model_id: "target", model_name: "Stable", mode: "fixed" as const, subscription_count: 1 };
    item.available_models!.models[0].used_elsewhere = [usage, { ...usage, model_id: "other", model_name: "Other" }];
    getSubscriptions.mockResolvedValue({ accounts: [item], problems: [] });
    const row = {
      ...usage,
      upstream_model: "example-model",
      version: "v1",
      eligible: true,
      selected: false,
      current: { mode: "fixed" as const, names: ["Original"], subscription_ids: ["original"] },
      proposed: null,
      reason: null,
    };
    vi.mocked(getBulkAssignments).mockResolvedValue({
      subscription_id: item.subscription_id,
      display_name: "primary",
      models: [row, { ...row, model_id: "other", model_name: "Other", selected: true }],
    });
    vi.mocked(saveBulkAssignments)
      .mockReset()
      .mockResolvedValue({
        results: [{ model_id: "target", status: "saved", message: "Assignment saved." }],
      });
    mount();
    expect(await screen.findByRole("button", { name: "Add to Other" })).toBeVisible();
    expect(screen.queryByRole("link", { name: /Add model/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add to Stable" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Assign primary to Stable" }));
    expect(dialog.queryByText("Other")).toBeNull();
    expect(dialog.getByText("Original")).toBeVisible();
    expect(dialog.getByText("Original, primary")).toBeVisible();
    expect(dialog.getByText("Distribute requests")).toBeVisible();
    expect(saveBulkAssignments).not.toHaveBeenCalled();
    const updated = account();
    updated.available_models!.models[0].used_here = [{ ...usage, mode: "distribution", subscription_count: 2 }];
    getSubscriptions.mockResolvedValue({ accounts: [updated], problems: [] });
    await user.click(dialog.getByRole("button", { name: "Save assignment" }));
    expect(saveBulkAssignments).toHaveBeenCalledExactlyOnceWith("oidc-browser-session", "primary", [
      { model_id: "target", version: "v1", action: "distribution" },
    ]);
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Stable" }).parentElement).toHaveTextContent(
        "Distributed · 2 subscriptions",
      ),
    );
    expect(screen.queryByRole("button", { name: /Add to/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Add model/ })).toBeNull();
  });

  it("shows one subscription at a time and keeps retired ones out of the paging", async () => {
    const user = userEvent.setup();
    const second = { account: "second", subscription_id: "subscription-second", display_name: "Second" };
    const retired = { account: "old", subscription_id: "subscription-old", display_name: "Old", retired: true };
    getSubscriptions.mockResolvedValue({ accounts: [account(retired), account(), account(second)], problems: [] });
    mount();
    expect(await screen.findByRole("region", { name: "Subscription primary" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Subscription Second" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next subscription" }));
    expect(await screen.findByRole("region", { name: "Subscription Second" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Subscription primary" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next subscription" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Fair use" })).toHaveAttribute(
      "href",
      expect.stringContaining("subscription_id=subscription-second"),
    );
  });

  it("opens the subscription named in the URL", async () => {
    const second = { account: "second", subscription_id: "subscription-second", display_name: "Second" };
    getSubscriptions.mockResolvedValue({ accounts: [account(), account(second)], problems: [] });
    mount("?subscription_id=subscription-second");
    expect(await screen.findByRole("region", { name: "Subscription Second" })).toBeVisible();
  });

  it("shows no threshold when the plan reports no quota window", async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        accounts: [
          { account: "primary", display_name: "primary", enabled: true, access: {}, unknown_ids: {}, windows: [] },
        ],
      }),
    );
    mount();
    const settings = await screen.findByRole("region", { name: "Subscription settings" });
    expect(settings).toHaveTextContent("Fair useOn");
    expect(settings).not.toHaveTextContent("limits from");
  });

  it("creates a named subscription and keeps its sign-in an explicit action", async () => {
    const user = userEvent.setup();
    const createdFields = {
      account: "sub_generated",
      subscription_id: "subscription-development",
      display_name: "Development",
      state: "login_required",
      token_valid: false,
    };
    const created = account(createdFields);
    createSubscription.mockImplementation(async () => {
      getSubscriptions.mockResolvedValue({ accounts: [account(), created], problems: [] });
      return created;
    });
    mount();
    await user.click(await screen.findByRole("button", { name: "Add subscription", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "Subscription name" }), { target: { value: "Development" } });
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add subscription", exact: true }));
    expect(await screen.findByRole("region", { name: "Subscription Development" })).toHaveTextContent(
      "Sign-in required",
    );
    expect(createSubscription).toHaveBeenCalledWith("oidc-browser-session", "Development");
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it("allows disconnecting expired credentials and lists affected models before confirmation", async () => {
    const user = userEvent.setup();
    getSubscriptions.mockResolvedValue({
      accounts: [account({ state: "token_expired", token_valid: false })],
      problems: [],
    });
    mount();
    await chooseAction(user, "Disconnect");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("region", { name: "Affected models" })).toHaveTextContent("example-model");
    expect(updateSubscription).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Confirm", exact: true }));
    await waitFor(() => expect(updateSubscription).toHaveBeenCalledWith("oidc-browser-session", "primary", "logout"));
  });

  it("renames the display name without changing its account selector", async () => {
    const user = userEvent.setup();
    renameSubscription.mockImplementation(async () => {
      const renamed = account({ display_name: "Production" });
      getSubscriptions.mockResolvedValue({ accounts: [renamed], problems: [] });
      return renamed;
    });
    mount();
    await chooseAction(user, "Rename");
    fireEvent.change(screen.getByRole("textbox", { name: "Subscription name" }), { target: { value: "Production" } });
    await user.click(screen.getByRole("button", { name: "Save name", exact: true }));
    expect(await screen.findByRole("region", { name: "Subscription Production" })).toHaveTextContent("example-model");
    expect(renameSubscription).toHaveBeenCalledWith("oidc-browser-session", "primary", "Production");
  });

  it("retires only after reviewing affected models and keeps history read-only", async () => {
    const user = userEvent.setup();
    updateSubscription.mockImplementation(async () => {
      const retired = account({ retired: true, state: "retired", token_valid: false });
      getSubscriptions.mockResolvedValue({ accounts: [retired], problems: [] });
      return retired;
    });
    mount();
    await chooseAction(user, "Retire subscription");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("region", { name: "Affected models" })).toHaveTextContent("example-model");
    expect(updateSubscription).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Confirm", exact: true }));
    await user.click(await screen.findByText("Retired subscriptions (1)"));
    expect(screen.queryByRole("region", { name: "Subscription primary" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "primary" }));
    const retired = screen.getByRole("region", { name: "Subscription primary" });
    expect(retired).toHaveTextContent("Retired");
    expect(within(retired).queryByRole("button")).not.toBeInTheDocument();
    expect(updateSubscription).toHaveBeenCalledWith("oidc-browser-session", "primary", "retire");
  });

  it("hides account details when saving a name loses administrator access", async () => {
    const user = userEvent.setup();
    createSubscription.mockRejectedValue(new ApiError("denied", 403, {}));
    mount();
    await user.click(await screen.findByRole("button", { name: "Add subscription", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "Subscription name" }), { target: { value: "Development" } });
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add subscription", exact: true }));
    expect(await screen.findByRole("link", { name: "Sign in again" })).toBeVisible();
    expect(screen.queryByText("current@example.test")).not.toBeInTheDocument();
  });

  it("links local and other assignments with routing modes and member counts", async () => {
    const item = account();
    Object.assign(item.available_models!.models[0], {
      configured: true,
      used_here: [
        { model_id: "m/1", model_name: "shared", mode: "distribution", subscription_count: 2 },
        { model_id: "m2", model_name: "fallback", mode: "priority", subscription_count: 3 },
      ],
      used_elsewhere: [{ model_id: "m3", model_name: "single", mode: "fixed", subscription_count: 1 }],
    });
    getSubscriptions.mockResolvedValue({ accounts: [item], problems: [] });
    mount();
    const shared = await screen.findByRole("link", { name: "shared" });
    expect(shared).toHaveAttribute("href", "/ui/models-and-endpoints?model=m%2F1");
    expect(screen.queryByRole("button", { name: "Add to single" })).toBeNull();
    expect(shared.parentElement).toHaveTextContent("Distributed · 2 subscriptions");
    expect(screen.getByRole("link", { name: "fallback" }).parentElement).toHaveTextContent(
      "Preferred with reserves · 3 subscriptions",
    );
    expect(screen.getByRole("link", { name: "single" }).parentElement).toHaveTextContent(
      "on another subscription · Fixed · 1 subscription",
    );
  });

  it("uses the existing session and shows quotas without a key form", async () => {
    mount();
    expect(await screen.findByRole("region", { name: "Subscription primary" })).toBeVisible();
    expect(screen.getByText("75% remaining")).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(getSubscriptions).toHaveBeenCalledWith("oidc-browser-session", expect.any(AbortSignal));
  });

  it.each(["internal_user", "proxy_admin_viewer", "org_admin"])("does not fetch accounts for %s", (role) => {
    auth.userRole = role;
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent("Proxy administrator access is required");
    expect(getSubscriptions).not.toHaveBeenCalled();
  });

  it("does not fetch before the server session has been checked", () => {
    auth.isLoading = true;
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your session");
    expect(getSubscriptions).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation before replacing an account", async () => {
    const user = userEvent.setup();
    const pending = account({
      known_account: { email: "current@example.test", account_id: "workspace-one" },
      pending_account: { email: "new@example.test", account_id: "workspace-two" },
    });
    getSubscriptions.mockResolvedValue({ accounts: [pending], problems: [] });
    mount();
    await user.click(await screen.findByRole("button", { name: "Use new account" }));
    expect(updateSubscription).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("new@example.test");
    await user.click(within(dialog).getByRole("button", { name: "Cancel", exact: true }));
    expect(updateSubscription).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Use new account" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm", exact: true }));
    await waitFor(() =>
      expect(updateSubscription).toHaveBeenCalledWith("oidc-browser-session", "primary", "pending/confirm"),
    );
  });

  it("keeps a failed sign-out visible and does not claim success", async () => {
    const user = userEvent.setup();
    updateSubscription.mockRejectedValue(new ApiError("unavailable", 503, {}));
    mount();
    await chooseAction(user, "Disconnect");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm", exact: true }));
    expect(
      await screen.findByText("The action could not be completed. Close this dialog and refresh the status."),
    ).toBeVisible();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel", exact: true }));
    expect(screen.getByRole("region", { name: "Subscription primary" })).toHaveTextContent("Signed in");
  });

  it("hides cached account details after permission is lost", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("current@example.test");
    getSubscriptions.mockRejectedValue(new ApiError("denied", 403, {}));
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(await screen.findByRole("link", { name: "Sign in again" })).toBeVisible();
    expect(screen.queryByText("current@example.test")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More actions for primary" })).not.toBeInTheDocument();
  });

  it("cancels a pending sign-in before requesting another code", async () => {
    const user = userEvent.setup();
    getSubscriptions.mockResolvedValue({
      accounts: [
        account({
          state: "login_pending",
          login: {
            user_code: "EXAMPLE-CODE",
            verification_url: "https://provider.example.test/device",
            expires_at: 2000000000,
          },
        }),
      ],
      problems: [],
    });
    mount();
    expect(await screen.findByRole("link", { name: "Open sign-in page" })).toHaveAttribute(
      "href",
      "https://provider.example.test/device",
    );
    await user.click(screen.getByRole("button", { name: "Request new code" }));
    await waitFor(() => expect(updateSubscription).toHaveBeenCalledTimes(2));
    expect(updateSubscription.mock.calls.map((args) => args[2])).toEqual(["login/cancel", "login"]);
  });

  it("does not create an executable link from an invalid provider URL", async () => {
    getSubscriptions.mockResolvedValue({
      accounts: [
        account({
          state: "login_pending",
          login: { user_code: "EXAMPLE-CODE", verification_url: "javascript:alert(1)", expires_at: 2000000000 },
        }),
      ],
      problems: [],
    });
    mount();
    expect(await screen.findByText("The provider did not return a secure sign-in URL.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open sign-in page" })).not.toBeInTheDocument();
  });
});
