import { invalidateQueriesWithPrefix } from './query';

export function refreshParticipation() {
  for (const path of ['/api/family', '/api/dashboard', '/api/chore-templates', '/api/activity', '/api/cash']) {
    invalidateQueriesWithPrefix(path);
  }
}
