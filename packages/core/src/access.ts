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
  recheck: ["ORGANIZER_ADMIN"],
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

export const paymentKinds = ["PRIMARY", "MANUAL", "AUTO", "SETUP", "REFUND"] as const;
export const paymentViews = ["open", "fulfillment", "refunds", "all"] as const;
export type PaymentView = (typeof paymentViews)[number];
export type PaymentReviewStatus =
  | "PENDING" | "FULFILLMENT_FAILED" | "PAID" | "EXPIRED" | "FAILED" | "READY" | "CANCELLED"
  | "REFUND_PENDING" | "SCHEDULED" | "REFUND_REVIEW" | "FROZEN_DISPUTE" | "RELEASED";

export interface PaymentCheck {
  operatorId: string;
  createdAt: string;
  before: PaymentReviewStatus;
  after: PaymentReviewStatus | null;
  outcome: "STARTED" | "CHECKED" | "ERROR";
}

export interface PaymentReview {
  id: string;
  kind: (typeof paymentKinds)[number];
  eventName: string;
  amountCents: number;
  currency: string;
  createdAt: string;
  status: PaymentReviewStatus;
  canRecheck: boolean;
  checks: PaymentCheck[];
}

export interface PaymentDashboard {
  counts: Record<PaymentView, number>;
  items: PaymentReview[];
  page: number;
  pages: number;
}
