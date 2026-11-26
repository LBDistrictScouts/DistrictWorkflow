import { parseActivityNotification } from '@district/contracts/activity-notification/validation';
import type { QueuedActivityNotification } from '@district/contracts/activity-notification/types';

export interface ActivityNotificationRepository {
  record(submission: QueuedActivityNotification): Promise<{ caseId: string; outcome: 'created' | 'duplicate' }>;
}

export async function consumeActivityNotification(body: string, environment: QueuedActivityNotification['environment'], repository: ActivityNotificationRepository, acknowledge: () => Promise<void>) {
  const submission = parseActivityNotification(JSON.parse(body));

  if (submission.environment !== environment) throw new Error('Submission environment does not match consumer');
  const result = await repository.record(submission);
  await acknowledge();

  return result;
}
