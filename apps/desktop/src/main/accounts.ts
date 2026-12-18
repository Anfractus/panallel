// Keys, sign-in and preferences, for the settings page alone. The main window
// shows text from chats, terminals and other machines, so it never reaches
// these: a page that ran something it should not could not change who the app
// talks to as. Nothing here sees a key after passing it on.
import type { Events, Method, Methods } from '@diptych/protocol/rpc.js';
import type { Settings, UsageSummary } from '@diptych/protocol/types.js';
import type { AccountsState, PreferencesPatch, SignInResult } from '../shared/api.js';

export type Request = <M extends Method>(method: M, params: Methods[M]['params']) => Promise<Methods[M]['result']>;

export interface AccountsHandlers {
  /** Opens the sign-in page in the browser. */
  openUrl: (url: string) => void;
  /** Something the settings show changed. */
  changed: () => void;
  /** Warnings from the service belong in the main window. */
  warnings: (list: string[]) => void;
}

export class Accounts {
  private waiter: ((r: Events['login.finished']) => void) | null = null;
  private signingIn: string | null = null;

  constructor(
    private readonly request: Request,
    private readonly version: string,
    private readonly on: AccountsHandlers,
  ) {}

  async state(): Promise<AccountsState> {
    const s = await this.request('state.get', {});
    // Whoever asks first gets the warnings; they are for the main window.
    if (s.warnings.length) this.on.warnings(s.warnings);
    return { extensions: s.extensions, settings: s.settings, signingIn: this.signingIn, version: this.version };
  }

  async setKey(extension: string, key: string): Promise<string> {
    const list = await this.request('keys.set', { extension, apiKey: key });
    return this.useIfFirst(extension, `${list.find((e) => e.id === extension)?.name ?? 'The'} key saved.`);
  }

  /** Opens an extension's sign-in page and waits until the browser comes back, or the sign-in ends. */
  async signIn(extension: string): Promise<SignInResult> {
    if (this.signingIn) throw new Error('A sign-in is already waiting for the browser.');
    this.signingIn = extension;
    this.on.changed();
    const finished = new Promise<Events['login.finished']>((resolve) => (this.waiter = resolve));
    try {
      const { url } = await this.request('login.start', { extension });
      this.on.openUrl(url);
      const r = await finished;
      const ext = (await this.state()).extensions.find((e) => e.id === extension);
      const name = ext?.name ?? 'the extension';
      if (!r.ok) return { ok: false, message: r.message ?? `Signing in to ${name} failed.` };
      if (!ext?.status.configured) return { ok: false, message: ext?.status.detail ?? `You are signed in, but ${name} is not ready to chat.` };
      const done = `Connected to ${name}${r.account ? ` as ${r.account}` : ''}.${ext.status.detail ? ` ${ext.status.detail}` : ''}`;
      return { ok: true, message: await this.useIfFirst(extension, done) };
    } finally {
      this.signingIn = null;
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
    if (r.extension === this.signingIn) this.waiter?.(r);
  }

  /** The service is gone: a sign-in it was running will not finish. */
  lost(): void {
    this.waiter?.({ extension: this.signingIn ?? '', ok: false, message: 'Lost the connection to the Diptych service. Try signing in again.' });
  }

  async signOut(extension: string): Promise<string> {
    const { revoked } = await this.request('logout', { extension });
    const { settings, extensions } = await this.state();
    const name = extensions.find((e) => e.id === extension)?.name ?? 'the extension';
    // Chats move to another extension that is ready, if there is one.
    const other = settings.provider === extension ? extensions.find((e) => e.id !== extension && e.status.configured) : undefined;
    if (other) {
      const models = await this.request('models.list', { extension: other.id }).catch(() => []);
      if (models[0]) await this.request('settings.set', { patch: { provider: other.id, model: models[0].id } });
    }
    return revoked
      ? `Disconnected from ${name}.`
      : `You are signed out here, but ${name} did not confirm it. You can also disconnect Diptych in your ${name} account settings.`;
  }

  save(patch: PreferencesPatch): Promise<Settings> {
    return this.request('settings.set', { patch });
  }

  /** Counts only: the service sends no message text with it. */
  usage(): Promise<UsageSummary> {
    return this.request('usage.summary', {});
  }

  /**
   * An extension just set up: chats use its first model right away when the
   * one they use is not ready (or there is none yet).
   */
  private async useIfFirst(extension: string, done: string): Promise<string> {
    const { settings, extensions } = await this.state();
    if (settings.provider === extension && settings.model) return done;
    if (!extensions.find((e) => e.id === settings.provider)?.status.configured) {
      const models = await this.request('models.list', { extension }).catch(() => []);
      if (models[0]) {
        await this.request('settings.set', { patch: { provider: extension, model: models[0].id } });
        return `${done} You can start chatting right away.`;
      }
    }
    return `${done} Pick one of its models in a chat's model menu.`;
  }
}
