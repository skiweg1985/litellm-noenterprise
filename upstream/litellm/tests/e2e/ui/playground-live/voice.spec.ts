import { expect, test, type Page } from "@playwright/test";

const realtimeVoices = ["Alloy", "Ash", "Ballad", "Cedar", "Coral", "Echo", "Marin", "Sage", "Shimmer", "Verse"];

async function openPlayground(page: Page) {
  const login = await page.request.post("/login", { form: { username: "admin", password: "fixture-dashboard-only" } });
  expect(login.ok()).toBeTruthy();
  await page.goto("/ui/playground/");
  await expect(page.getByRole("button", { name: "Endpoint", exact: true })).toBeVisible({ timeout: 60000 });
}

async function chooseEndpoint(page: Page, label: string) {
  const endpoint = page.getByRole("button", { name: "Endpoint", exact: true });
  await endpoint.click();
  await page.getByRole("menuitemradio", { name: label, exact: true }).click();
}

async function closed(page: Page) {
  await expect(page.getByRole("option")).toHaveCount(0);
}

async function chooseModel(page: Page, model: string) {
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: model, exact: true }).click();
  await closed(page);
}

async function openVoices(page: Page) {
  await page.getByRole("combobox", { name: "Voice", exact: true }).click();
  await expect(page.getByRole("option", { selected: true })).toBeVisible();
}

async function voiceNames(page: Page): Promise<string[]> {
  await openVoices(page);
  const labels = await page.getByRole("option").allInnerTexts();
  await page.getByRole("option", { selected: true }).click();
  await closed(page);
  return labels.map((label) => label.split(" - ")[0].trim());
}

async function chooseVoice(page: Page, name: RegExp) {
  await openVoices(page);
  await page.getByRole("option", { name }).click();
  await closed(page);
}

test("GPT-Live is offered on its own endpoint only and holds a conversation", async ({ page }) => {
  await openPlayground(page);
  await chooseEndpoint(page, "/v1/realtime");
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await expect(page.getByRole("option", { name: "fixture-realtime", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "fixture-voice", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await closed(page);

  await chooseEndpoint(page, "/v1/live/sessions");
  await chooseModel(page, "fixture-voice");
  expect(await voiceNames(page)).toHaveLength(38);
  await chooseVoice(page, /^Flitz/);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Connected. Speak into your microphone.")).toBeVisible();
  await expect(page.getByText("Good morning", { exact: true })).toBeVisible();
  await expect(page.getByText("Hello from Live", { exact: true })).toBeVisible();
  // Keep speaking long enough for the fixture to measure the rate.
  await page.waitForTimeout(5000);
  await page.getByRole("button", { name: "Mute", exact: true }).click();
  await page.getByRole("button", { name: "Unmute", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByText("Session ended after 7 seconds")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});

test("GPT-Realtime offers its own voices and works by text and microphone", async ({ page }) => {
  await openPlayground(page);
  await chooseEndpoint(page, "/v1/realtime");
  await chooseModel(page, "fixture-realtime");
  expect(await voiceNames(page)).toEqual(realtimeVoices);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Connected to realtime API")).toBeVisible();
  await page.getByPlaceholder("Type a message or use the mic...").fill("Typed for Realtime");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Hello from Realtime")).toBeVisible();
  await page.getByTitle("Start recording").click();
  await expect(page.getByText("Realtime heard")).toBeVisible();
  await expect(page.getByText(/^Error:/)).toHaveCount(0);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});

test("Nova Sonic offers Amazon's voices and receives audio at its declared rate", async ({ page }) => {
  await openPlayground(page);
  await chooseEndpoint(page, "/v1/realtime");
  await chooseModel(page, "fixture-nova");
  const voices = await voiceNames(page);
  expect(voices).toHaveLength(16);
  expect(voices).not.toContain("Alloy");
  await chooseVoice(page, /^Lennart/);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Connected to realtime API")).toBeVisible();
  await page.getByTitle("Start recording").click();
  await expect(page.getByText("Hello from Nova")).toBeVisible({ timeout: 20000 });
  // Keep speaking long enough for the fixture to measure the rate.
  await page.waitForTimeout(6000);
  await expect(page.getByText(/^Error:/)).toHaveCount(0);
  await page.getByTitle("Stop recording").click();
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});
