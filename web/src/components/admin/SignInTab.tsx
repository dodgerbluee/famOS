import { useState, type ReactNode } from 'react';
import { api, type OAuthProviderConfig, type OAuthPublicProvider } from '../../api/client';
import { copyText } from '../../lib/copyText';
import { refreshFamily } from '../../lib/family';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { toast } from '../../lib/toast';
import { useOwnPassword } from '../settings/ownPassword';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { CallbackAddress } from './CallbackAddress';

interface SignInInfo {
  callbackUrl: string;
  passwordFirst: boolean;
  /** Set with OAUTH_* on the server, so there is nothing to edit here. */
  fromServer: OAuthPublicProvider | null;
}

const PATH = '/api/admin/oauth-providers';

/** Works is null when the address answers, but the client ID and secret could not be checked. */
interface TestResult { works: boolean | null; text: string }

const ask = (path: string, body = {}): Promise<TestResult> => api.post<{ works: boolean | null; reason?: string }>(path, body)
  .then(({ works, reason }) => ({ works, text: works ? 'It works' : reason || 'It did not work' }))
  .catch((err: unknown) => ({ works: false, text: err instanceof Error && err.message ? err.message : 'Could not test it' }));

const copyCallback = async (address: string) => {
  if (await copyText(address)) toast('Callback address copied', 'success');
  else toast('Could not copy. Select the address and copy it yourself.', 'error');
};

function TestAnswer({ result, before = '' }: { result?: TestResult | null; /** Shown until there is one. */ before?: string }) {
  const tone = result?.works === false ? 'text-negative' : 'text-ink-muted';
  return <span role="status" className={`block min-w-0 [overflow-wrap:anywhere] empty:hidden ${tone}`}>{result?.works ? <Badge status="on">{result.text}</Badge> : result?.text ?? before}</span>;
}

export function SignInTab() {
  const { data: providers, error, refetch } = useQuery<OAuthProviderConfig[]>(PATH, () => api.get(PATH));
  const { data: info } = useQuery<SignInInfo>('/api/admin/sign-in', () => api.get('/api/admin/sign-in'));
  const [open, setOpen] = useState<OAuthProviderConfig | 'new' | null>(null);
  const [removing, setRemoving] = useState<OAuthProviderConfig | null>(null);
  const [testing, setTesting] = useState('');
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const fromServer = info?.fromServer;

  const test = async (id: string) => {
    setTesting(id);
    const result = await ask(`${PATH}/${id}/test`);
    setResults((current) => ({ ...current, [id]: result }));
    setTesting('');
  };

  const refresh = () => {
    setResults({});
    invalidateQueriesWithPrefix('/api/admin/sign-in');
    // Who is connected to what changes too.
    refreshFamily();
  };

  return (
    <>
      <Section title="Ways to sign in"><div className="hz-rows">
        <SettingRow title="Username and password" badge={<Badge status="on" />} about={info?.passwordFirst === false
        ? 'Behind "Use a password" at sign-in, because OAUTH_ALLOW_LOCAL_LOGIN is off on the server. It still works for everyone who has a password, also when single sign-on is down.'
        : 'Works for everyone who has a password, also when single sign-on is down.'} />
        <SettingRow title="New accounts" about="An admin adds someone under Users, or an invite from Settings > People lets them make their own." />
      </div></Section>
      <Section title="Single sign-on" action={<button type="button" className="hz-button" onClick={() => setOpen('new')}>Add provider</button>}>
        {error && <LoadError what="the providers" onRetry={refetch} shown={Boolean(providers)} />}
        {!providers && !error && <LoadingRows label="Loading providers" />}
        {providers?.length === 0 && !fromServer && <p className="py-3 text-ink-muted">Add an OpenID Connect provider, such as Authentik, Keycloak or Okta, so people can sign in with it.</p>}
        <div className="hz-rows">
          {providers?.map((provider) => {
            const result = results[provider.id];
            return (
              <SettingRow key={provider.id} title={provider.displayName} badge={<Badge status={!provider.hasClientSecret || result?.works === false ? 'error' : provider.enabled ? 'on' : 'off'} />} about={(
                <>
                  {provider.issuerUrl}<br />
                  {!provider.hasClientSecret ? 'Its client secret can’t be read any more. Press Edit and enter it again.'
                    : provider.autoRegister ? 'New people get an account the first time they sign in' : 'New people need an account first'}
                  <TestAnswer result={result} />
                </>
              )}>
                <button type="button" className="hz-button" aria-label={`Test ${provider.displayName}`} disabled={testing === provider.id} onClick={() => void test(provider.id)}>{testing === provider.id ? 'Testing…' : 'Test'}</button>
                <button type="button" className="hz-button" aria-label={`Edit ${provider.displayName}`} onClick={() => setOpen(provider)}>Edit</button>
                <button type="button" className="hz-button" aria-label={`Remove ${provider.displayName}`} onClick={() => { refetch(); setRemoving(provider); }}>Remove</button>
              </SettingRow>
            );
          })}
          {providers && fromServer && <SettingRow title={fromServer.displayName} badge={<Badge status="on" />} about="Set with the OAUTH_ settings of the server." />}
          {info?.callbackUrl && (
            <SettingRow title="Callback address" about={<>Enter it at your provider: <code className="select-all text-ink">{info.callbackUrl}</code></>}>
              <button type="button" className="hz-button" onClick={() => void copyCallback(info.callbackUrl)}>Copy</button>
            </SettingRow>
          )}
        </div>
      </Section>
      {open && <ProviderDialog provider={open === 'new' ? null : open} callback={info?.callbackUrl} onClose={() => { setOpen(null); refresh(); }} />}
      {removing && (
        <ConfirmDialog
          danger title={`Remove ${removing.displayName}?`} action="Remove provider"
          message={whatRemovingDoes(providers?.find(({ id }) => id === removing.id) ?? removing)}
          onConfirm={async () => { await api.delete(`${PATH}/${removing.id}`); refresh(); }}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

function whatRemovingDoes({ connected, stranded }: OAuthProviderConfig) {
  if (connected === 0) return 'Nobody is connected to it. To pause it, turn it off in Edit.';
  return [
    connected === 1
      ? '1 person is connected. Their connection is deleted, and they sign in with their password or another provider. Their account stays.'
      : `${connected} people are connected. Their connections are deleted, and they sign in with their password or another provider. Their accounts stay.`,
    'To pause it, turn it off in Edit.',
    stranded > 0 && `${stranded} of them ${stranded === 1 ? 'has' : 'have'} no other way to sign in. Set a password for them in Users first.`,
  ].filter(Boolean).join(' ');
}

function Step({ number, title, about, className = '', children }: { number: number; title: string; about?: string; className?: string; children: ReactNode }) {
  return (
    <section className={`grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 rounded-card border p-4 ${className}`}>
      <div className="flex gap-2.5">
        <span aria-hidden="true" className="grid size-6 flex-none place-items-center rounded-full bg-ink text-xs font-bold text-panel">{number}</span>
        <div>
          <h3 className="font-semibold text-ink">{title}</h3>
          {about && <p className="text-sm text-ink-muted">{about}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Switch({ title, about, checked, onChange }: { title: string; about: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-center justify-between gap-3">
      <span className="min-w-0"><b className="block font-semibold">{title}</b><span className="block text-sm text-ink-muted">{about}</span></span>
      <input type="checkbox" role="switch" className="hz-switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

const COLUMNS = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,13.75rem),1fr))]';

function ProviderDialog({ provider, callback, onClose }: {
  provider: OAuthProviderConfig | null;
  /** Where the provider sends people back to, once the server has said so. */
  callback?: string;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    displayName: provider?.displayName ?? '', clientId: provider?.clientId ?? '', clientSecret: '', issuerUrl: provider?.issuerUrl ?? '',
    scopes: provider?.scopes ?? 'openid,profile,email', autoRegister: provider?.autoRegister ?? false, enabled: provider?.enabled ?? true,
  });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  // Whoever runs a provider decides who signs in with it, admins included.
  const newClient = !provider || form.clientId.trim() !== provider.clientId || Boolean(form.clientSecret)
    || form.issuerUrl.trim() !== provider.issuerUrl;
  const turnsOn = Boolean(provider && form.enabled && !provider.enabled);
  const own = useOwnPassword(newClient || turnsOn,
    `Needed to ${!provider ? 'add a provider' : newClient ? 'change where people sign in' : 'turn a provider on'}`);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<(TestResult & { tried: string }) | null>(null);
  // Without a secret the server takes the saved one, if the address and client ID are still the same.
  const { issuerUrl, clientId, clientSecret } = form;
  const settings = { id: provider?.id, issuerUrl, clientId, clientSecret };
  const typed = JSON.stringify(settings);
  const test = async () => {
    setTesting(true);
    setResult(null);
    setResult({ ...await ask(`${PATH}/test`, settings), tried: typed });
    setTesting(false);
  };
  const save = () => (provider
    ? api.put(`${PATH}/${provider.id}`, { ...form, clientSecret: form.clientSecret || undefined, ...own.sent })
    : api.post(PATH, { ...form, ...own.sent }));
  return (
    <FormDialog
      size="wide"
      title={provider ? `Edit ${provider.displayName}` : 'Add provider'}
      description="A sign-in service that speaks OpenID Connect."
      action={provider ? 'Save provider' : 'Add provider'}
      save={save}
      canSave={own.canSave}
      extra={(
        <div className="flex min-w-0 flex-[1_1_15rem] items-center gap-3 text-sm max-md:basis-full">
          <button type="button" className="hz-button flex-none" disabled={testing || !form.issuerUrl.trim()} onClick={() => void test()}>{testing ? 'Testing…' : 'Test'}</button>
          {/* An answer says nothing about what was typed after it. */}
          <TestAnswer result={result?.tried === typed ? result : null} before="Tries these settings without saving" />
        </div>
      )}
      onClose={onClose}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Step number={1} title="Set up at your provider" about={provider ? 'The app there needs this address' : 'Create an app there with this address'} className="border-transparent bg-panel-raised">
          {callback && <CallbackAddress address={callback} />}
          <label className="hz-field">Scopes<input className="hz-input" autoComplete="off" value={form.scopes} onChange={(event) => set({ scopes: event.target.value })} /><span>Separated by commas</span></label>
        </Step>
        <Step number={2} title="Bring back from your provider" about="It shows these once the app exists" className="border-border-subtle">
          <label className="hz-field">Address<input type="url" className="hz-input" required autoComplete="off" placeholder="https://auth.example.com/application/o/famos/" value={form.issuerUrl} onChange={(event) => set({ issuerUrl: event.target.value })} /><span>{provider ? 'The issuer URL. A new one needs the client secret again, and everyone connects again with their password.' : 'The issuer URL from your provider'}</span></label>
          <label className="hz-field">Client ID<input className="hz-input" required autoComplete="off" value={form.clientId} onChange={(event) => set({ clientId: event.target.value })} /></label>
          <SecretInput label="Client secret" required saved={provider?.hasClientSecret ?? false} value={form.clientSecret} onChange={(clientSecret) => set({ clientSecret })} help={provider && !provider.hasClientSecret ? 'The saved one can’t be read any more. Enter it again.' : undefined} />
        </Step>
      </div>
      <Step number={3} title="Finish here" className="border-transparent pb-0 pt-1">
        <div className={`${COLUMNS} gap-4`}>
          <label className="hz-field">Name on the button<input className="hz-input" required autoComplete="off" placeholder="Home login" value={form.displayName} onChange={(event) => set({ displayName: event.target.value })} /></label>
          {newClient && own.field}
        </div>
        <div className={`${COLUMNS} gap-x-12 gap-y-2`}>
          <Switch title="Create accounts" about="Anyone your provider lets in gets an account" checked={form.autoRegister} onChange={(autoRegister) => set({ autoRegister })} />
          <Switch title="On" about="Show it on the sign-in page" checked={form.enabled} onChange={(enabled) => set({ enabled })} />
        </div>
        {/* Below the switch that asks for it, which then stays where it was pressed. */}
        {!newClient && own.field}
      </Step>
    </FormDialog>
  );
}
