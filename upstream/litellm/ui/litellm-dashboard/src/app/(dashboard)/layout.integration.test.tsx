import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { renderWithProviders, screen, testQueryClient, waitFor, within } from "../../../tests/test-utils";
import { AuthProvider } from "@/contexts/AuthContext";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import Layout from "./layout";
import MySubscriptionUsagePage from "./my-subscription-usage/page";

vi.unmock("@/app/(dashboard)/hooks/useAuthorized");
vi.unmock("@/lib/toast");
const route = vi.hoisted(() => ({
  pathname: "/ui/guardrails",
  adminDisabled: false,
  replace: vi.fn(),
  currentUser: { user_id: "layout-admin", user_role: "proxy_admin", user_email: null as string | null },
}));
let deploymentWarnings: { warnings: { id: string; severity: string; ignore: null }[]; ignore_available: boolean };
let plugins: { name: string; display_name: string; url: string }[];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: route.replace }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => route.pathname,
}));

beforeEach(() => {
  route.pathname = "/ui/guardrails";
  route.adminDisabled = false;
  route.replace.mockClear();
  route.currentUser = { user_id: "layout-admin", user_role: "proxy_admin", user_email: null };
  testQueryClient.clear();
  localStorage.clear();
  deploymentWarnings = { warnings: [], ignore_available: true };
  plugins = [];
  const claims = {
    key: "sk-layout-test",
    user_id: "layout-admin",
    user_role: "proxy_admin",
    login_method: "sso",
    exp: Date.now() / 1000 + 3600,
  };
  const token = `${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify(claims))}.test`;
  document.cookie = `token=${token}; Path=/`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, "http://localhost").pathname;
      switch (path) {
        case "/litellm/.well-known/litellm-ui-config":
          return Response.json({ server_root_path: "", proxy_base_url: "", admin_ui_disabled: route.adminDisabled });
        case "/oidc/session":
          return Response.json({ user_id: "personal-user", role: "internal_user", admin_access: false });
        case "/chatgpt/fair-use/me":
          return Response.json({ user_id: "personal-user", accounts: [] });
        case "/get/ui_settings":
        case "/get/ui_theme_settings":
          return Response.json({ values: {} });
        case "/api/plugins":
          return Response.json(plugins);
        case "/api/plugins/auth-token":
          return Response.json({});
        case "/team/list":
        case "/organization/list":
          return Response.json([]);
        case "/health/readiness/details":
          return Response.json({ status: "healthy", litellm_version: "1.109.5" });
        case "/health/deployment_warnings":
          return Response.json(deploymentWarnings);
        case "/health/license": {
          const license = {
            has_license: false,
            license_type: null,
            expiration_date: null,
            allowed_features: [],
            limits: { max_users: null, max_teams: null },
          };
          return Response.json(license);
        }
        case "/user/available_users": {
          const usage = {
            total_users: null,
            total_users_used: 1,
            total_users_remaining: null,
            total_teams: null,
            total_teams_used: 0,
            total_teams_remaining: null,
          };
          return Response.json(usage);
        }
        case "/management/v1/users/me":
          return Response.json(route.currentUser);
        case "/sso/get/ui_settings":
          return Response.json({});
        case "/get/user_banner":
          return Response.json({ enabled: false, message: "", severity: "info" });
        case "/get/latest_release_info": {
          const release = { version: "99.0.0", release_url: "", bug_fixes: 0, new_features: 0, other_updates: 0 };
          return Response.json(release);
        }
        case "/public/litellm_blog_posts":
          return Response.json({ posts: [] });
        default:
          throw new Error(`Unexpected request: ${url}`);
      }
    }),
  );
});

afterEach(() => {
  testQueryClient.clear();
  vi.unstubAllGlobals();
  document.cookie = "token=; Max-Age=0; Path=/";
  localStorage.clear();
});

describe("dashboard overlay boundaries", () => {
  it("should render the page with mobile navigation closed", async () => {
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <h1>Gateway page</h1>
        </Layout>
      </AuthProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Gateway page" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Navigation" })).not.toBeInTheDocument();
  });

  it("should show no upstream upgrade notice and look up no release", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <h1>Gateway page</h1>
        </Layout>
      </AuthProvider>,
    );

    const [bell] = await screen.findAllByRole("button", { name: /^Notifications/ });
    await user.click(bell);
    expect(await screen.findByRole("article", { name: "LiteLLM Auto Router" })).toBeVisible();
    expect(screen.queryByText(/v99\.0\.0/)).not.toBeInTheDocument();
    const paths = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input), "http://localhost"))
      .map(({ pathname }) => pathname);
    expect(paths).not.toContain("/get/latest_release_info");
  });

  it.each([
    {
      name: "dialog",
      role: "dialog",
      slot: "dialog-overlay",
      page: (
        <Dialog>
          <DialogTrigger>Open page overlay</DialogTrigger>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Page overlay</DialogTitle>
            <DialogClose>Close page overlay</DialogClose>
          </DialogContent>
        </Dialog>
      ),
    },
    {
      name: "alert dialog",
      role: "alertdialog",
      slot: "alert-dialog-overlay",
      page: (
        <AlertDialog>
          <AlertDialogTrigger>Open page overlay</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogTitle>Page overlay</AlertDialogTitle>
            <AlertDialogCancel>Close page overlay</AlertDialogCancel>
          </AlertDialogContent>
        </AlertDialog>
      ),
    },
    {
      name: "sheet",
      role: "dialog",
      slot: "sheet-overlay",
      page: (
        <Sheet>
          <SheetTrigger>Open page overlay</SheetTrigger>
          <SheetContent showCloseButton={false}>
            <SheetTitle>Page overlay</SheetTitle>
            <SheetClose>Close page overlay</SheetClose>
          </SheetContent>
        </Sheet>
      ),
    },
  ])("should display the page $name backdrop while navigation is closed", async ({ role, slot, page }) => {
    const user = userEvent.setup();
    renderWithProviders(
      <AuthProvider>
        <Layout>{page}</Layout>
      </AuthProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Open page overlay" }));
    await screen.findByRole(role, { name: "Page overlay" });
    expect(
      screen.getAllByRole("presentation", { hidden: true }).find((element) => element.dataset.slot === slot),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close page overlay" }));
  });

  it("should return focus to the navigation trigger after closing the drawer with Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <h1>Gateway page</h1>
        </Layout>
      </AuthProvider>,
    );

    const trigger = await screen.findByRole("button", { name: "Open navigation" });
    await user.click(trigger);
    const navigation = await screen.findByRole("dialog", { name: "Navigation" });
    expect(within(navigation).getByRole("link", { name: "Virtual Keys" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe("personal subscription route", () => {
  it("links to personal usage in an internal user's dashboard navigation", async () => {
    const claims = {
      key: "sk-internal-test",
      user_id: "reader",
      user_role: "internal_user",
      exp: Date.now() / 1000 + 3600,
    };
    document.cookie = `token=${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify(claims))}.test; Path=/`;
    route.currentUser = { user_id: "reader", user_role: "internal_user", user_email: null };
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <h1>Home</h1>
        </Layout>
      </AuthProvider>,
    );
    await userEvent.setup().click(await screen.findByRole("button", { name: "Open navigation" }));
    const nav = within(await screen.findByRole("dialog", { name: "Navigation" }));
    expect(nav.getByRole("link", { name: "My subscription usage" })).toHaveAttribute(
      "href",
      "/ui/my-subscription-usage",
    );
  });

  it("opens for a verified personal-only OIDC session with the administration UI disabled", async () => {
    route.pathname = "/ui/my-subscription-usage/";
    const claims = {
      key: "oidc-browser-session",
      user_id: "personal-user",
      user_role: "internal_user",
      exp: Date.now() / 1000 + 3600,
    };
    document.cookie = `token=${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify(claims))}.test; Path=/`;
    route.adminDisabled = true;
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <MySubscriptionUsagePage />
        </Layout>
      </AuthProvider>,
    );
    expect(await screen.findByText("No subscriptions available to you.")).toBeVisible();
    expect(screen.getByRole("link", { name: "My subscription usage" })).toHaveAttribute(
      "href",
      "/ui/my-subscription-usage",
    );
    expect(screen.queryByRole("button", { name: "Open navigation" })).not.toBeInTheDocument();
    expect(route.replace).not.toHaveBeenCalled();
    const requested = vi.mocked(fetch).mock.calls.map(([input]) =>
      new URL(input instanceof Request ? input.url : String(input), "http://localhost").pathname,
    );
    expect(requested).not.toContain("/management/v1/users/me");
  });
});

describe("deployment health in the dashboard shells", () => {
  it.each([
    { shell: "gateway header", pluginMode: null },
    { shell: "plugin navbar", pluginMode: "agent-plane" },
  ])("should show the icon, the critical row and the panel in the $shell", async ({ pluginMode }) => {
    const user = userEvent.setup();
    deploymentWarnings = {
      warnings: [{ id: "env_credential_login", severity: "critical", ignore: null }],
      ignore_available: true,
    };
    if (pluginMode) {
      plugins = [{ name: pluginMode, display_name: "Agent plane", url: "" }];
      localStorage.setItem("litellm_plugin_mode", pluginMode);
    }
    renderWithProviders(
      <AuthProvider>
        <Layout>
          <h1>Gateway page</h1>
        </Layout>
      </AuthProvider>,
    );

    expect(
      (await screen.findAllByRole("button", { name: "Deployment health, 1 active warning" })).length,
    ).toBeGreaterThan(0);
    await user.click(await screen.findByRole("button", { name: "Review" }));

    const panel = await screen.findByRole("dialog", { name: "Deployment health" });
    expect(within(panel).getByRole("article", { name: "Environment-credential login is enabled" })).toBeVisible();
  });
});
