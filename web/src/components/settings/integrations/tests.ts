import { api } from '../../../api/client';
import type { TestResult } from './SettingsDialog';

const answers = (path: string, msg: string) => async (): Promise<TestResult> => {
  await api.get(path);
  return { ok: true, msg };
};

/** The same checks as the Test buttons in the list. */
export const TESTS = {
  weather: answers('/api/weather', 'The forecast arrived'),
  frigate: async (): Promise<TestResult> => {
    const { available } = await api.get<{ available: boolean }>('/api/cameras/status');
    return { ok: available, msg: available ? 'Frigate answers' : 'Frigate does not answer at this address, or refuses the login or secret' };
  },
  gatus: answers('/api/gatus/status', 'Gatus answers'),
  seerr: answers('/api/seerr/requests', 'It answers and accepts the key'),
  vikunja: answers('/api/vikunja/projects', 'Vikunja answers and accepts the token'),
};
