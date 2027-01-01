import { api } from '../../../api/client';
import type { TestResult } from './SettingsForm';

const check = (service: string) => (values: Record<string, string>) => api.post<TestResult>(`/api/settings/${service}/test`, values);

/** Each tries what is in the form, without saving it. */
export const TESTS = {
  weather: check('weather'),
  frigate: check('frigate'),
  gatus: check('gatus'),
  seerr: check('seerr'),
  vikunja: check('vikunja'),
};
