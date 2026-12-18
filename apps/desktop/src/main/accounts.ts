// Keys, ChatGPT sign-in and preferences, for the settings page alone. The
// main window shows text from chats, terminals and other machines, so it
// never reaches these: a page that ran something it should not could not
// change who the app talks to as. Nothing here sees a key after passing it on.
import type { Events, Method, Methods } from '@diptych/protocol/rpc.js';
import type { Settings, UsageSummary } from '@diptych/protocol/types.js';
import type { AccountsState, KeyProvider, PreferencesPatch, SignInResult } from '../shared/api.js';

export type Request = <M extends Method>(method: M, params: Methods[M]['params']) => Promise<Methods[M]['result']>;

export interface AccountsHandlers {
  /** Opens the sign-in page in the browser. */
  openUrl: (url: string) => void;
  /** Something the settings show changed. */
  changed: () => void;
  /** Warnings from the service belong in the main window. */
  warnings: (list: string[]) => void;
}

const FIRST_MODEL = { provider: 'deepseek', model: 'deepseek-flash' } as const;

export class Accounts {
  private waiter: ((r: Events['login.finished']) => void) | null = null;
  private signingIn = false;

  constructor(
    private readonly request: Request,
    private readonly version: string,
    private readonly on: AccountsHandlers,
  ) {}

  async state(): Promise<AccountsState> {
    const s = await this.request('state.get', {});
    // Whoever asks first gets the warnings; they are for the main window.
    if (s.warnings.length) this.on.warnings(s.warnings);
    return { providers: s.providers, settings: s.settings, signingIn: this.signingIn, version: this.version };
  }

  async setKey(provider: KeyProvider, key: string): Promise<string> {
    const list = await this.request('keys.set', { provider, apiKey: key });
    if (provider === 'openai') return "OpenAI key saved. Pick one of its models in a chat's model menu.";
    // A first key: chats use it right away, unless another provider is already set up.
    const { settings } = await this.state();
    const first = !list.find((p) => p.id === settings.provider)?.configured;
    if (provider === 'claude') {
      const models = first ? await this.request('models.list', { provider: 'claude' }).catch(() => []) : [];
      if (!models[0]) return "Claude key saved. Pick one of its models in a chat's model menu.";
      await this.request('settings.set', { patch: { provider: 'claude', model: models[0].id } });
      return 'Claude key saved. You can start chatting right away.';
    }
    if (settings.provider !== 'deepseek' && first) await this.request('settings.set', { patch: FIRST_MODEL });
    return 'DeepSeek key saved. You can start chatting right away.';
  }

  /** Opens ChatGPT's sign-in page and waits until the browser comes back, or the sign-in ends. */
  async signIn(): Promise<SignInResult> {
    if (this.signingIn) throw new Error('A sign-in is already waiting for the browser.');
    this.signingIn = true;
    this.on.changed();
    const finished = new Promise<Events['login.finished']>((resolve) => (this.waiter = resolve));
    try {
      const { url } = await this.request('login.start', { provider: 'chatgpt' });
      this.on.openUrl(url);
      const r = await finished;
      if (!r.ok) return { ok: false, message: r.message ?? 'ChatGPT sign-in failed.' };
      if (!r.planUsage) return { ok: false, message: 'You are signed in, but plan usage was not allowed. Sign in again and allow it.' };
      try {
        const models = await this.request('models.list', { provider: 'chatgpt' });
        if (models[0]) await this.request('settings.set', { patch: { provider: 'chatgpt', model: models[0].id } });
      } catch {
        // The model can be picked at the top of a chat.
      }
      return { ok: true, message: `Connected to ChatGPT${r.email ? ` as ${r.email}` : ''}. Plan usage is on.` };
    } finally {
      this.signingIn = false;
      this.waiter = null;
      this.on.changed();
    }
  }

  async cancelSignIn(): Promise<void> {
    if (!this.signingIn) return;
    await this.request('login.cancel', {});
  }

  /** The service told how a sign-in ended. */
  loginFinished(r: Events['login.finished']): void {
    this.waiter?.(r);
  }

  /** The service is gone: a sign-in it was running will not finish. */
  lost(): void {
    this.waiter?.({ ok: false, message: 'Lost the connection to the Diptych service. Try signing in again.' });
  }

  async signOut(): Promise<string> {
    const { revoked } = await this.request('logout', { provider: 'chatgpt' });
    const { settings } = await this.state();
    if (settings.provider === 'chatgpt') await this.request('settings.set', { patch: FIRST_MODEL });
    return revoked
      ? 'Disconnected from ChatGPT.'
      : 'The session was removed here, but OpenAI did not confirm it. You can also disconnect the app in ChatGPT under Settings, Security.';
  }

  save(patch: PreferencesPatch): Promise<Settings> {
    return this.request('settings.set', { patch });
  }

  /** Counts only: the service sends no message text with it. */
  usage(): Promise<UsageSummary> {
    return this.request('usage.summary', {});
  }
}
