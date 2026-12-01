import { useId } from "react";
import type { Access } from "@/lib/http/subscriptionFairUse";
import TeamDropdown from "@/components/common_components/team_dropdown";
import UserDropdown from "@/components/common_components/UserDropdown";
import { Field, FieldLabel } from "@/components/ui/field";
export const groupLabel = { teams: "Team", users: "User" };

export function MemberPicker({
  group,
  value = null,
  onSelect,
}: {
  group: keyof Access;
  value?: string | null;
  onSelect: (id: string | null) => void;
}) {
  const id = useId();
  const Picker = group === "teams" ? TeamDropdown : UserDropdown;
  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={id}>Add {group === "teams" ? "team" : "user"}</FieldLabel>
      <Picker id={id} showId={false} value={value} onChange={onSelect} />
    </Field>
  );
}
