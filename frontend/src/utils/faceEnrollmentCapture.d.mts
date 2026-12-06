export interface EnrollmentPose { key: string; label: string }
export const ENROLLMENT_POSES: EnrollmentPose[];
export const ENROLLMENT_SAMPLE_INTERVAL_MS: number;
export function enrollmentSampleCount(value: unknown): number;
export function enrollmentPoses(count: number): EnrollmentPose[];
export function enrollmentFailureMessage(reason: string): string;
export function enrollmentCaptureProgress(samplesCaptured: number, count: number, holdPercent?: number): number;
export function enrollmentHoldProgress(startedAt: number, now: number): { percent: number; complete: boolean };
