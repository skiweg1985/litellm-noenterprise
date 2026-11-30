"use client";

import { clearTokenCookies, getCookie } from "@/utils/cookieUtils";
import { checkTokenValidity, decodeToken } from "@/utils/jwtUtils";
import { useEffect, useMemo } from "react";
import { effectiveSessionRole, formatUserRole, isViewOnlySessionRole } from "@/utils/roles";
import { usePathname } from "next/navigation";
import { uiHref } from "@/utils/uiHref";
import { useOidcSession } from "@/hooks/useOidcSession";
import { useCurrentUser } from "./currentUser/useCurrentUser";
import { redirectToLogin } from "./redirectToLogin";
import { useUIConfig } from "./uiConfig/useUIConfig";

const useAuthorized = () => {
  const { data: uiConfig, isLoading: isUIConfigLoading } = useUIConfig();

  const token = typeof document !== "undefined" ? getCookie("token") : null;

  const decoded = useMemo(() => decodeToken(token), [token]);
  const isTokenValid = useMemo(() => checkTokenValidity(token), [token]);
  const pathname = usePathname();
  const path = pathname?.replace(/\/+$/, "");
  const personalPage = path === uiHref("connect") || path === uiHref("my-subscription-usage");
  const session = useOidcSession(decoded?.key ?? null, decoded?.user_id);
  // An OIDC browser session takes its identity from /oidc/session. The proxy limits browser
  // sessions without administration access to personal routes, so /users/me is skipped there.
  const {
    data: currentUser,
    isLoading: isCurrentUserLoading,
    isError: isCurrentUserError,
  } = useCurrentUser(
    isTokenValid && !session.enabled ? decoded?.key ?? null : null,
    decoded?.auth_header_name,
    !isUIConfigLoading,
  );
  const serverRole = (session.enabled ? session.data?.role : currentUser?.user_role) ?? "";
  const isLoading = isUIConfigLoading || (session.enabled ? session.isPending : isCurrentUserLoading);
  const isAuthorized =
    isTokenValid &&
    (session.enabled
      ? !!session.data && !session.isError && (!uiConfig?.admin_ui_disabled || personalPage)
      : !uiConfig?.admin_ui_disabled && !isCurrentUserError);

  // Single useEffect for all redirect logic
  useEffect(() => {
    if (isLoading) return;

    if (!isAuthorized) {
      if (token) {
        clearTokenCookies();
      }
      redirectToLogin();
    }
  }, [isLoading, isAuthorized, token]);

  return {
    isLoading,
    isAuthorized,
    isOidcSession: session.enabled,
    adminAccess: session.data?.admin_access ?? false,
    token: isAuthorized ? token : null,
    accessToken: decoded?.key ?? null,
    userId: (session.enabled ? session.data?.user_id : currentUser?.user_id) ?? null,
    userEmail: (session.enabled ? decoded?.user_email : currentUser?.user_email) ?? null,
    userRole: effectiveSessionRole(serverRole),
    userRoleLabel: formatUserRole(serverRole),
    isViewOnly: isViewOnlySessionRole(serverRole),
    premiumUser: decoded?.premium_user ?? null,
    disabledPersonalKeyCreation: decoded?.disabled_non_admin_personal_key_creation ?? null,
    loginMethod: decoded?.login_method ?? null,
    showSSOBanner: decoded?.login_method === "username_password",
    passwordResetRequired: decoded?.password_reset_required === true,
  };
};

export default useAuthorized;
