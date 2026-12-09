export interface ApplicationReviewEvent {
  stage?: string | null;
  action?: string | null;
  createdAt?: string | Date | null;
  reviewer?: { fullName?: string | null } | null;
}

export interface ReviewableApplication {
  status?: string | null;
  applicationReviews?: ApplicationReviewEvent[] | null;
}

export function currentApplicationReviewCycle(events?: readonly ApplicationReviewEvent[]): ApplicationReviewEvent[];

export function getAnoFinalApprovalGate(application: ReviewableApplication): {
  ready: boolean;
  seniorCompleted: boolean;
  platoonSeniorCompleted: boolean;
  pendingStage: string | null;
  currentCycle: ApplicationReviewEvent[];
};
