// Only delegated roles can be assigned through the organizer studio.
// Company administrators are bootstrapped separately. Gate staff use assignments.
export const teamRoles = ["SITE_DESIGNER", "EVENT_MANAGER", "GATE_SUPERVISOR", "FINANCE"] as const;
export type TeamRole = (typeof teamRoles)[number];
export type MemberRole = TeamRole | "INACTIVE";
export type UserRole = "FAN" | "ORGANIZER_ADMIN" | "GATE_STAFF" | TeamRole;

export const permissions = {
  draft: ["ORGANIZER_ADMIN", "SITE_DESIGNER"],
  publish: ["ORGANIZER_ADMIN"],
  events: ["ORGANIZER_ADMIN", "EVENT_MANAGER"],
  gates: ["ORGANIZER_ADMIN", "GATE_SUPERVISOR"],
  finance: ["ORGANIZER_ADMIN", "FINANCE"],
  access: ["ORGANIZER_ADMIN"]
} as const satisfies Record<string, readonly UserRole[]>;

export function can(role: string | undefined, permission: keyof typeof permissions) {
  return permissions[permission].some((allowed) => allowed === role);
}

export interface TeamMember {
  id: string;
  email: string;
  role: MemberRole;
  revision: number;
}

export interface EventFinance {
  id: string;
  name: string;
  currency: string;
  paidOrders: number;
  charged: number;
  held: number;
  disputed: number;
}
