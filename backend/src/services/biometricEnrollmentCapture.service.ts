const ALL_ENROLLMENT_POSES = ['FRONT', 'LEFT', 'RIGHT', 'UP', 'DOWN'] as const;

export function configuredEnrollmentSampleCount(raw = process.env.ENROLL_SAMPLE_COUNT): number {
  const count = raw === undefined || raw.trim() === '' ? 3 : Number(raw);
  if (!Number.isInteger(count) || count < 3 || count > 5) {
    throw new Error('ENROLL_SAMPLE_COUNT must be an integer from 3 to 5.');
  }
  return count;
}

export function enrollmentPoseSequence(sampleCount = configuredEnrollmentSampleCount()): string[] {
  if (!Number.isInteger(sampleCount) || sampleCount < 3 || sampleCount > 5) {
    throw new Error('Enrollment sample count must be from 3 to 5.');
  }
  return [...ALL_ENROLLMENT_POSES.slice(0, sampleCount)];
}

export function isExpectedEnrollmentPose(sampleIndex: number, pose: unknown, sampleCount = configuredEnrollmentSampleCount()): boolean {
  return Number.isInteger(sampleIndex) && enrollmentPoseSequence(sampleCount)[sampleIndex] === pose;
}
