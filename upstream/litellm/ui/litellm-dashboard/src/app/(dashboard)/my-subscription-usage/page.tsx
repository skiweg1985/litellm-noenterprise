"use client";
import { useQuery } from "@tanstack/react-query";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { WalletCards } from "lucide-react";
import { Meter, MeterIndicator, MeterTrack } from "@/components/shared/Meter";
import { Page, PageContent } from "@/components/shared/Page";
import { PageHeader, PageHeaderDescription, PageHeaderTitle } from "@/components/shared/PageHeader";
import { StatusBadge } from "@/components/shared/table_cells/status_badge";
import { ErrorMessage, LoadingCard } from "@/components/subscriptions/SubscriptionPage";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/card";
import { getMySubscriptionUsage, type PersonalAccount } from "@/lib/http/subscriptionFairUse";
import { policyNotice, windowTitle, localReset, percent } from "@/components/subscriptions/fair-use/presentation";
import { fairUseKey, polling, type Session } from "@/components/subscriptions/fair-use/queries";

function PersonalUsage({ account }: { account: PersonalAccount }) {
  const notice = policyNotice(account);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="break-words">{account.display_name}</h2>
        </CardTitle>
        {!notice && account.windows.every((window) => !window.scarce) && (
          <p className="text-muted-foreground">No limits are active.</p>
        )}
      </CardHeader>
      <CardContent>
        {notice ? (
          <p className="text-muted-foreground">{notice}</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            {account.windows.map((window) => {
              const reset = localReset(window.reset_at);
              return (
                <section aria-label={windowTitle(window)} className="min-w-0 space-y-3" key={window.id}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium">{windowTitle(window)}</h3>
                    {window.throttled && (
                      <StatusBadge tone="warning" label={reset ? "Limited until " + reset : "Limited"} />
                    )}
                  </div>
                  <p className="tabular-nums">
                    Your share: {percent(window.share)} · Your allowance:{" "}
                    {window.factor === 0 ? "Exempt" : percent(window.allowance)}
                  </p>
                  {window.allowance > 0 && (
                    <Meter
                      aria-label="Your share of your allowance"
                      getAriaValueText={() => percent(window.share) + " of " + percent(window.allowance)}
                      min={0}
                      max={window.allowance}
                      value={Math.min(window.allowance, window.share)}
                    >
                      <MeterTrack>
                        <MeterIndicator tone={window.throttled ? "warning" : "default"} />
                      </MeterTrack>
                    </Meter>
                  )}
                  {!window.throttled && reset && <p className="text-xs text-muted-foreground">Resets {reset}</p>}
                </section>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Usage({ session }: { session: Session }) {
  const query = useQuery({
    queryKey: [...fairUseKey(session), "me"],
    queryFn: ({ signal }) => getMySubscriptionUsage(session.accessToken, signal),
    ...polling,
  });
  return (
    <Page>
      <PageHeader>
        <PageHeaderTitle>
          <WalletCards aria-hidden />
          My subscription usage
        </PageHeaderTitle>
        <PageHeaderDescription>Your shares, allowances and reset times</PageHeaderDescription>
      </PageHeader>
      <PageContent>
        {query.isPending && <LoadingCard label="Loading your usage…" />}
        {query.isError ? (
          <ErrorMessage>Could not load your subscription usage.</ErrorMessage>
        ) : (
          query.data &&
          (query.data.accounts.length ? (
            query.data.accounts.map((account, i) => <PersonalUsage key={account.display_name + i} account={account} />)
          ) : (
            <p className="text-sm text-muted-foreground">No subscriptions available to you.</p>
          ))
        )}
      </PageContent>
    </Page>
  );
}
export default function MySubscriptionUsagePage() {
  const { userId, accessToken, isLoading, isAuthorized } = useAuthorized();
  if (isLoading)
    return (
      <p role="status" className="p-6">
        Checking your session…
      </p>
    );
  if (!isAuthorized || !accessToken)
    return (
      <p role="alert" className="p-6">
        Sign in to view your subscription usage.
      </p>
    );
  return <Usage session={{ userId, accessToken }} />;
}
