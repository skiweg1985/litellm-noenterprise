"use client";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { isProxyAdminRole } from "@/utils/roles";
import { Meter, MeterIndicator, MeterTrack } from "@/components/shared/Meter";
import { StatusBadge, type StatusTone } from "@/components/shared/table_cells/status_badge";
import { ErrorMessage, LoadingCard, SubscriptionPage } from "@/components/subscriptions/SubscriptionPage";
import { cn } from "@/lib/cva.config";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TableCell, TableRow } from "@/components/ui/table";
import { FairUseTable, NameCell, NumberCell } from "@/components/subscriptions/fair-use/FairUseTable";
import { SubscriptionBrowser, selectSubscription } from "@/components/subscriptions/SubscriptionBrowser";
import { useModelSubscriptions } from "@/components/subscriptions/SubscriptionPicker";
import { useSubscriptionLogRouting } from "@/components/logs/request/subscriptionLogRouting";
import { FactorsEditor } from "@/components/subscriptions/fair-use/FactorsEditor";
import { ModelWeightsEditor } from "@/components/subscriptions/fair-use/ModelWeightsEditor";
import { useDirectoryNames, useFairUseStatus, type Session } from "@/components/subscriptions/fair-use/queries";
import { policyNotice, windowTitle, localReset, percent } from "@/components/subscriptions/fair-use/presentation";
import type { AdminAccount } from "@/lib/http/subscriptionFairUse";

function SubscriptionStatus({ account, names }: { account: AdminAccount; names: Map<string, string> }) {
  const notice = policyNotice(account);
  return (
    <Card aria-label={account.display_name} role="region" className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h3 className="break-words">{account.display_name}</h3>
        </CardTitle>
        {notice && <p className="text-muted-foreground">{notice}</p>}
      </CardHeader>
      {account.windows.length > 0 && (
        <CardContent className={cn("grid min-w-0 gap-6", account.windows.length > 1 && "2xl:grid-cols-2")}>
          {account.windows.map((window) => {
            const reset = localReset(window.reset_at);
            return (
              <section key={window.id} aria-label={windowTitle(window)} className="min-w-0 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-medium">{windowTitle(window)}</h4>
                  {!notice && window.scarce && <StatusBadge tone="warning" label="Limited" />}
                </div>
                <div className="space-y-1.5">
                  <p className="tabular-nums">
                    {window.used_percent == null ? "Usage unavailable" : percent(window.used_percent) + " used"} ·
                    limits from {percent(window.threshold)}
                  </p>
                  {window.used_percent != null && (
                    <Meter value={Math.min(100, window.used_percent)} aria-label={windowTitle(window) + " usage"}>
                      <MeterTrack>
                        <MeterIndicator tone={!notice && window.scarce ? "warning" : "default"} />
                      </MeterTrack>
                    </Meter>
                  )}
                  {reset && <p className="text-xs text-muted-foreground">Resets {reset}</p>}
                </div>
                {window.users.length ? (
                  <FairUseTable
                    name={windowTitle(window) + " users"}
                    columns={[
                      "User",
                      { label: "Share", align: "right" },
                      { label: "Allowance", align: "right" },
                      { label: "Factor", align: "right" },
                      "Status",
                    ]}
                  >
                    {[...window.users]
                      .sort((a, b) => b.share - a.share)
                      .map((user) => (
                        <TableRow key={user.user_id}>
                          <NameCell id={user.user_id}>{names.get(user.user_id) ?? user.user_id}</NameCell>
                          <NumberCell>{percent(user.share)}</NumberCell>
                          <NumberCell>{percent(user.allowance)}</NumberCell>
                          <NumberCell>{user.factor === 0 ? "Exempt" : user.factor}</NumberCell>
                          <TableCell className="px-3">
                            <StatusBadge
                              tone={user.throttled ? "warning" : "neutral"}
                              label={user.throttled ? "Limited" : "Available"}
                            />
                          </TableCell>
                        </TableRow>
                      ))}
                  </FairUseTable>
                ) : (
                  account.quota_state === "current" && <p className="text-muted-foreground">No usage this window.</p>
                )}
              </section>
            );
          })}
        </CardContent>
      )}
    </Card>
  );
}

function accountItem(account: AdminAccount, retired: boolean) {
  const limited = !policyNotice(account) && account.windows.some((window) => window.scarce);
  const used = account.windows.map((window) => window.used_percent).filter((value) => value != null);
  let status = limited ? "Limited" : "Available";
  if (account.quota_state !== "current") status = "Paused";
  if (!account.enabled) status = "Off";
  const tone: StatusTone = status === "Available" ? "success" : "neutral";
  return {
    id: account.subscription_id,
    name: account.display_name,
    status: retired ? undefined : status,
    tone: limited ? ("warning" as const) : tone,
    value: !retired && used.length ? `${Math.round(Math.max(...used))}% used` : undefined,
    retired,
    account,
  };
}

function FairUseDashboard({ session }: { session: Session }) {
  const status = useFairUseStatus(session);
  const accounts = status.isError ? [] : status.data?.accounts ?? [];
  const [route, setRoute] = useSubscriptionLogRouting();
  const registry = useModelSubscriptions(session.accessToken);
  const retired = new Set(
    registry.data?.accounts.filter((account) => account.retired).map((account) => account.subscription_id),
  );
  const items = accounts.map((account) => accountItem(account, retired.has(account.subscription_id)));
  const selected = selectSubscription(items, route.subscription_id);
  const names = useDirectoryNames(
    session,
    accounts.flatMap((account) => account.windows.flatMap((window) => window.users.map((user) => user.user_id))),
  );
  return (
    <SubscriptionPage
      view="fair-use"
      subscriptionId={selected?.id}
      description="Shares, limits and weights across your subscriptions"
    >
      <section aria-labelledby="status-heading" className="space-y-4">
        <h2 id="status-heading" className="text-lg font-semibold">
          Subscription status
        </h2>
        {status.isPending && <LoadingCard label="Loading subscription status…" />}
        {status.isError && <ErrorMessage>Could not load subscription status.</ErrorMessage>}
        {status.isSuccess && !accounts.length && <p className="text-sm text-muted-foreground">No subscriptions yet.</p>}
        {items.length > 0 && (
          <SubscriptionBrowser
            items={items}
            selectedId={selected?.id ?? null}
            onSelect={(id) => void setRoute({ subscription_id: id }, { history: "push" })}
          >
            {selected ? (
              <SubscriptionStatus key={selected.id} account={selected.account} names={names.users} />
            ) : (
              <p className="text-sm text-muted-foreground">No active subscriptions.</p>
            )}
          </SubscriptionBrowser>
        )}
      </section>
      <FactorsEditor
        session={session}
        unknown={{
          teams: new Set(accounts.flatMap((account) => account.unknown_ids.teams ?? [])),
          users: new Set(accounts.flatMap((account) => account.unknown_ids.users ?? [])),
        }}
      />
      <ModelWeightsEditor session={session} />
    </SubscriptionPage>
  );
}
export default function FairUsePage() {
  const { userId, accessToken, userRole, isViewOnly, isLoading, isAuthorized } = useAuthorized();
  if (isLoading)
    return (
      <p role="status" className="p-6">
        Checking your session…
      </p>
    );
  const canManage = !isViewOnly && isProxyAdminRole(userRole ?? "");
  if (!isAuthorized || !accessToken || !canManage)
    return (
      <p role="alert" className="p-6">
        Proxy administrator access is required to manage fair use.
      </p>
    );
  return <FairUseDashboard key={JSON.stringify([userId, accessToken])} session={{ accessToken, userId }} />;
}
