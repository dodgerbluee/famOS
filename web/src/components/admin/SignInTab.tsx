import { useState } from 'react';
import { api, type OAuthProviderConfig } from '../../api/client';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { useOwnPassword } from '../settings/ownPassword';
import { TestMessage, type TestResult } from '../settings/integrations/SettingsDialog';
import { CopyLink } from '../ui/CopyLink';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { Select } from '../ui/Select';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';

interface SignInInfo { callbackUrl: string; passwordFirst: boolean; active: { name: string; displayName: string }[] }

const PATH = '/api/admin/oauth-providers';

const ask = (path: string, body = {}): Promise<TestResult> => api.post<{ ok: boolean; error?: string }>(path, body)
  .then(({ ok, error }) => ({ ok, msg: ok ? 'It answers.' : error || 'It did not answer.' }))
  .catch((err: unknown) => ({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' }));

export function SignInTab() {
  const { data: providers, error, refetch } = useQuery<OAuthProviderConfig[]>(PATH, () => api.get(PATH));
  const { data: info } = useQuery<SignInInfo>('/api/admin/sign-in', () => api.get('/api/admin/sign-in'));
  const [open, setOpen] = useState<OAuthProviderConfig | 'new' | null>(null);
  const [testing, setTesting] = useState('');
  const [results, setResults] = useState<Record<string, TestResult>>({});
  // Set with OAUTH_* on the server, so there is nothing to edit here.
  const fromServer = info?.active.filter(({ name }) => providers && !providers.some((provider) => provider.name === name)) ?? [];

  const test = async (id: string) => {
    setTesting(id);
    const result = await ask(`${PATH}/${id}/test`);
    setResults((current) => ({ ...current, [id]: result }));
    setTesting('');
  };

  return (
    <>
      <Section title="Password"><SettingRow title="Username and password" badge={<Badge status="on" />} about={info?.passwordFirst === false
        ? 'Behind "Use a password" at sign-in, because OAUTH_ALLOW_LOCAL_LOGIN is off on the server. It still works for everyone who has a password, also when single sign-on is down.'
        : 'Works for everyone who has a password, also when single sign-on is down.'} /></Section>
      <Section title="Single sign-on" intro="Sign in with an OpenID Connect provider, such as Authentik or Keycloak." action={<button type="button" className="hz-button" onClick={() => setOpen('new')}>Add provider</button>}>
        {error && <LoadError what="the providers" onRetry={refetch} shown={Boolean(providers)} />}
        {!providers && !error && <LoadingRows label="Loading providers" />}
        {providers?.length === 0 && fromServer.length === 0 && <p className="py-3 text-ink-muted">No providers yet.</p>}
        <div className="hz-rows">
          {providers?.map((provider) => {
            const result = results[provider.id];
            return (
              <SettingRow key={provider.id} title={provider.displayName} badge={<Badge status={result && !result.ok ? 'error' : provider.enabled ? 'on' : 'off'} />} about={<>{provider.issuerUrl}<TestMessage result={result ?? null} /></>}>
                <button type="button" className="hz-button" aria-label={`Test ${provider.displayName}`} disabled={testing === provider.id} onClick={() => void test(provider.id)}>{testing === provider.id ? 'Testing…' : 'Test'}</button>
                <button type="button" className="hz-button" aria-label={`Edit ${provider.displayName}`} onClick={() => setOpen(provider)}>Edit</button>
              </SettingRow>
            );
          })}
          {fromServer.map(({ name, displayName }) => <SettingRow key={name} title={displayName} badge={<Badge status="on" />} about="Set with the OAUTH_ settings of the server." />)}
        </div>
        {info?.callbackUrl && <div className="mt-3"><CopyLink label="Callback address, to enter at the provider" link={info.callbackUrl} /></div>}
      </Section>
      {open && <ProviderDialog provider={open === 'new' ? null : open} onClose={() => { setOpen(null); setResults({}); invalidateQueriesWithPrefix(PATH); invalidateQueriesWithPrefix('/api/admin/sign-in'); invalidateQueriesWithPrefix('/api/auth/oauth/providers'); }} />}
    </>
  );
}

function ProviderDialog({ provider, onClose }: { provider: OAuthProviderConfig | null; onClose: () => void }) {
  const [form, setForm] = useState({
    name: provider?.name ?? '', displayName: provider?.displayName ?? '', providerType: provider?.providerType ?? 'authentik' as OAuthProviderConfig['providerType'],
    clientId: provider?.clientId ?? '', clientSecret: '', issuerUrl: provider?.issuerUrl ?? '', scopes: provider?.scopes ?? 'openid,profile,email',
    autoRegister: provider?.autoRegister ?? false, enabled: provider?.enabled ?? true,
  });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  // Whoever runs a provider decides who signs in with it, admins included.
  const own = useOwnPassword(!provider || form.providerType !== provider.providerType || form.clientId.trim() !== provider.clientId || Boolean(form.clientSecret)
    || form.issuerUrl.trim() !== provider.issuerUrl || (form.autoRegister && !provider.autoRegister) || (form.enabled && !provider.enabled),
  'Confirms who may sign people in to this app.');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const test = async () => {
    setTesting(true);
    setResult(null);
    setResult(await ask(`${PATH}/test`, { issuerUrl: form.issuerUrl }));
    setTesting(false);
  };
  const save = () => (provider
    ? api.put(`${PATH}/${provider.id}`, { ...form, clientSecret: form.clientSecret || undefined, ...own.sent })
    : api.post(PATH, { ...form, name: form.name.trim(), ...own.sent }));
  return (
    <FormDialog
      title={provider ? `Edit ${provider.displayName}` : 'Add a sign-in provider'}
      action={provider ? 'Save' : 'Add provider'}
      save={save}
      canSave={own.canSave}
      remove={provider ? { action: 'Delete', title: `Delete ${provider.displayName}?`, message: 'Nobody can sign in with it any more. People who have no password then need an admin to set one.', run: () => api.delete(`${PATH}/${provider.id}`) } : undefined}
      extra={<button type="button" className="hz-button me-auto" disabled={testing || !form.issuerUrl.trim()} onClick={() => void test()}>{testing ? 'Testing…' : 'Test address'}</button>}
      onClose={onClose}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="hz-field">Name on the button<input className="hz-input" required placeholder="Authentik" value={form.displayName} onChange={(event) => set({ displayName: event.target.value })} /></label>
        <label className="hz-field">Identifier<input className="hz-input" required disabled={Boolean(provider)} autoCapitalize="none" placeholder="authentik" value={form.name} onChange={(event) => set({ name: event.target.value })} /><span>Cannot be changed later.</span></label>
      </div>
      <div className="hz-field"><span>Kind</span>
        <Select aria-label="Kind" className="hz-input" value={form.providerType} onValueChange={(value) => set({ providerType: value as OAuthProviderConfig['providerType'] })}>
          <option value="authentik">Authentik</option>
          <option value="generic_oidc">Other OpenID Connect</option>
        </Select>
      </div>
      <label className="hz-field">Issuer address<input type="url" className="hz-input" required placeholder="https://auth.example.com/application/o/famos/" value={form.issuerUrl} onChange={(event) => set({ issuerUrl: event.target.value })} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="hz-field">Client ID<input className="hz-input" required autoComplete="off" value={form.clientId} onChange={(event) => set({ clientId: event.target.value })} /></label>
        <SecretInput label="Client secret" required saved={provider?.hasClientSecret ?? false} value={form.clientSecret} onChange={(clientSecret) => set({ clientSecret })} />
      </div>
      <label className="hz-field">Scopes<input className="hz-input" autoComplete="off" value={form.scopes} onChange={(event) => set({ scopes: event.target.value })} /><span>Separate them with commas.</span></label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.autoRegister} onChange={(event) => set({ autoRegister: event.target.checked })} />Anyone who signs in with it joins the family</label>
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />Show it at sign-in</label>
      {own.field}
      <TestMessage result={result} />
    </FormDialog>
  );
}
