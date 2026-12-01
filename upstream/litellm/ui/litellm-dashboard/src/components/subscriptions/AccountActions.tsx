import { Ban, MoreHorizontal, Pencil, Unplug } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cva.config";
import type { SubscriptionAccount, SubscriptionAction } from "@/lib/http/chatgptSubscriptions";

export type RequestAction = (steps: SubscriptionAction[], title?: string, description?: string) => void;

export function AccountActions({
  account,
  busy,
  request,
  rename,
}: {
  account: SubscriptionAccount;
  busy: boolean;
  request: RequestAction;
  rename: () => void;
}) {
  const name = account.display_name || account.account;
  return (
    <div className="flex shrink-0 flex-wrap gap-2">
      {(account.state === "ok" || account.state === "token_expired") && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => request(["refresh"])}>
          Refresh session
        </Button>
      )}
      {account.state === "login_pending" ? (
        <>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => request(["login/cancel", "login"])}>
            Request new code
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => request(["login/cancel"])}>
            Cancel sign-in
          </Button>
        </>
      ) : (
        <Button
          size="sm"
          variant={account.token_valid ? "outline" : "default"}
          disabled={busy}
          onClick={() =>
            request(
              ["login"],
              account.token_valid ? "Sign in again?" : undefined,
              "The current account remains active while you complete the new sign-in.",
            )
          }
        >
          {account.token_valid ? "Sign in again" : "Start sign-in"}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`More actions for ${name}`}
          disabled={busy}
          className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground")}
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onClick={() => rename()}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          {account.state !== "logged_out" && (
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                request(
                  ["logout"],
                  `Disconnect ${name}?`,
                  "New requests cannot use this subscription until you sign in again. Requests already sent may finish. This also clears the remembered account.",
                )
              }
            >
              <Unplug />
              Disconnect
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              request(
                ["retire"],
                `Retire ${name}?`,
                "This removes its saved connection and prevents future sign-in or model use. Requests already sent may finish. Its history remains available.",
              )
            }
          >
            <Ban />
            Retire subscription
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
