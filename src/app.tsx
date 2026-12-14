import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import chalk from 'chalk';
import stringWidth from 'string-width';
import open from 'open';
import type { Chat, ChatMessage, Credentials, ModelInfo, ProviderId, Settings, Usage } from './core/types.js';
import { ProviderError } from './core/types.js';
import { deleteChat, listChats, loadCredentials, loadSettings, newChat, saveChat, saveCredentials, saveSettings, takeStoreWarnings, titleFrom } from './core/store.js';
import { COMMAND_HELP, parseCommand, type Command } from './core/commands.js';
import { formatCost } from './core/pricing.js';
import { APP_DISPLAY_NAME } from './core/paths.js';
import { PROVIDERS, PROVIDER_ORDER, isConfigured, listModels, streamChat } from './providers/index.js';
import { login, logout } from './auth/siwc.js';
import { buildChatLines } from './render/chatLines.js';
import { wrapLines } from './render/markdown.js';
import { TextInput, visibleInputLines } from './ui/TextInput.js';

type Mode = 'input' | 'sidebar' | 'picker' | 'prompt' | 'help' | 'confirm' | 'login';
type Tone = 'info' | 'ok' | 'error';
type PickerItem = { kind: 'header'; label: string; hint?: string } | { kind: 'model'; model: ModelInfo };

function truncate(s: string, w: number): string {
  if (stringWidth(s) <= w) return s;
  let out = '';
  for (const ch of s) {
    if (stringWidth(out + ch) > w - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** Spreads left and right text across the given width. */
function spread(left: string, right: string, width: number): string {
  const gap = width - stringWidth(left) - stringWidth(right);
  if (gap < 1) return truncate(left, Math.max(4, width - stringWidth(right) - 1)) + ' ' + right;
  return left + ' '.repeat(gap) + right;
}

export function App({ onQuit }: { onQuit: () => void }) {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ cols: stdout.columns || 100, rows: stdout.rows || 30 });
  useEffect(() => {
    const onResize = () => setSize({ cols: stdout.columns, rows: stdout.rows });
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);

  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const credsRef = useRef<Credentials>(loadCredentials());
  const [, setCredsVersion] = useState(0);
  const saveCreds = useCallback((c: Credentials) => {
    credsRef.current = c;
    saveCredentials(c);
    setCredsVersion((v) => v + 1);
  }, []);

  const [chats, setChats] = useState<Chat[]>(() => listChats());
  const [current, setCurrent] = useState<Chat>(() => newChat());
  const [mode, setMode] = useState<Mode>('input');
  const [sidebarIndex, setSidebarIndex] = useState(0);
  const [input, setInput] = useState('');
  const [notice, setNotice] = useState<{ text: string; tone: Tone } | null>(null);
  const [streamingIndex, setStreamingIndex] = useState<number | undefined>();
  const [scroll, setScroll] = useState(0);
  const [showReasoning, setShowReasoning] = useState(false);
  const [keyPrompt, setKeyPrompt] = useState<{ provider: 'deepseek' | 'openai'; value: string } | null>(null);
  const [picker, setPicker] = useState<{ loading: boolean; items: PickerItem[]; index: number }>({ loading: false, items: [], index: 0 });
  const [loginUrl, setLoginUrl] = useState<string>();
  const abortRef = useRef<AbortController | null>(null);
  const loginAbortRef = useRef<AbortController | null>(null);
  const noticeTimer = useRef<NodeJS.Timeout | undefined>(undefined);

  const flash = useCallback((text: string, tone: Tone = 'info', ms = 6000) => {
    setNotice({ text, tone });
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), ms);
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  // Damaged data files are set aside by the store; tell the user where they went.
  const showStoreWarnings = useCallback(() => {
    const w = takeStoreWarnings();
    if (w.length) flash(w.join(' '), 'error', 20000);
  }, [flash]);
  useEffect(showStoreWarnings, [showStoreWarnings]);

  const refreshChats = useCallback(() => {
    setChats(listChats());
    showStoreWarnings();
  }, [showStoreWarnings]);
  const streaming = streamingIndex !== undefined;

  // ---------- Sending messages ----------
  const sendMessage = useCallback(
    async (text: string) => {
      if (streaming) {
        flash('Wait for the reply to finish before sending another message, or press Esc to stop it.', 'error');
        return;
      }
      const provider = settings.provider;
      const meta = PROVIDERS[provider];
      if (!isConfigured(provider, credsRef.current)) {
        flash(`${meta.label} is not set up. Type ${meta.setupCmd} to get started (${meta.setupWhere}).`, 'error', 10000);
        return;
      }
      const now = new Date().toISOString();
      const userMsg: ChatMessage = { role: 'user', content: text, createdAt: now };
      const reply: ChatMessage = { role: 'assistant', content: '', provider, model: settings.model, createdAt: now };
      const chat: Chat = {
        ...current,
        title: current.messages.length ? current.title : titleFrom(text),
        updatedAt: now,
        messages: [...current.messages, userMsg, reply],
      };
      const idx = chat.messages.length - 1;
      setCurrent(chat);
      setStreamingIndex(idx);
      setScroll(0);

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const buf: { content: string; reasoning: string; usage?: Usage; cost?: number; error?: string } = { content: '', reasoning: '' };
      const flush = () =>
        setCurrent((c) =>
          c.id !== chat.id
            ? c
            : {
                ...c,
                messages: c.messages.map((m, i) =>
                  i === idx ? { ...m, content: buf.content, reasoning: buf.reasoning || undefined, usage: buf.usage, costUsd: buf.cost, error: buf.error } : m,
                ),
              },
        );
      // Update the screen ~12 times a second instead of on every chunk (less flicker).
      const timer = setInterval(flush, 80);
      try {
        const events = streamChat(
          provider,
          credsRef.current,
          saveCreds,
          {
            model: settings.model,
            messages: chat.messages.slice(0, idx),
            system: settings.systemPrompt || undefined,
            thinking: settings.thinking && meta.supportsThinking,
            effort: settings.effort,
          },
          ctrl.signal,
        );
        for await (const ev of events) {
          if (ev.type === 'text') buf.content += ev.text;
          else if (ev.type === 'reasoning') buf.reasoning += ev.text;
          else if (ev.type === 'usage') {
            buf.usage = ev.usage;
            buf.cost = ev.costUsd;
          }
        }
      } catch (err) {
        const e = err as ProviderError;
        buf.error = e.code === 'aborted' || ctrl.signal.aborted ? 'Stopped.' : e.message;
      } finally {
        clearInterval(timer);
        flush();
        abortRef.current = null;
        setStreamingIndex(undefined);
        setCurrent((c) => {
          if (c.id !== chat.id) return c;
          const saved = { ...c, updatedAt: new Date().toISOString() };
          saveChat(saved);
          return saved;
        });
        refreshChats();
      }
    },
    [current, flash, refreshChats, saveCreds, settings, streaming],
  );

  // ---------- Model picker ----------
  const openPicker = useCallback(async () => {
    setMode('picker');
    setPicker({ loading: true, items: [], index: 0 });
    const items: PickerItem[] = [];
    for (const id of PROVIDER_ORDER) {
      const meta = PROVIDERS[id];
      if (!isConfigured(id, credsRef.current)) {
        items.push({ kind: 'header', label: meta.label, hint: `not set up · ${meta.setupCmd}` });
        continue;
      }
      try {
        const models = await listModels(id, credsRef.current, saveCreds);
        items.push({ kind: 'header', label: meta.label, hint: models.length ? undefined : 'no models found' });
        for (const m of models) items.push({ kind: 'model', model: m });
      } catch (err) {
        items.push({ kind: 'header', label: meta.label, hint: (err as Error).message });
      }
    }
    const curIdx = items.findIndex((it) => it.kind === 'model' && it.model.provider === settings.provider && it.model.id === settings.model);
    const firstIdx = items.findIndex((it) => it.kind === 'model');
    setPicker({ loading: false, items, index: curIdx >= 0 ? curIdx : Math.max(0, firstIdx) });
  }, [saveCreds, settings.model, settings.provider]);

  const movePicker = (dir: 1 | -1) =>
    setPicker((p) => {
      let i = p.index;
      for (let n = 0; n < p.items.length; n++) {
        i = (i + dir + p.items.length) % p.items.length;
        if (p.items[i]?.kind === 'model') return { ...p, index: i };
      }
      return p;
    });

  // ---------- ChatGPT sign-in ----------
  const doLogin = useCallback(async () => {
    if (loginAbortRef.current) return;
    const ctrl = new AbortController();
    loginAbortRef.current = ctrl;
    setLoginUrl(undefined);
    setMode('login');
    try {
      const prev = credsRef.current.chatgpt;
      const rec = await login({
        hostId: settings.hostId!,
        existing: prev?.client_id ? prev : undefined,
        onUrl: setLoginUrl,
        openBrowser: (u) => open(u),
        signal: ctrl.signal,
      });
      saveCreds({ ...credsRef.current, chatgpt: rec });
      if (rec.planUsage) {
        flash(`Connected to ChatGPT${rec.email ? ` (${rec.email})` : ''}. Plan usage is on.`, 'ok', 8000);
        try {
          const models = await listModels('chatgpt', credsRef.current, saveCreds);
          if (models[0]) updateSettings({ provider: 'chatgpt', model: models[0].id });
        } catch {
          // if the model list fails, the user can pick one in the picker
        }
      } else {
        flash('You are signed in, but plan usage was not allowed. Try again with /login chatgpt.', 'error', 10000);
      }
    } catch (err) {
      flash((err as Error).message, 'error', 10000);
    } finally {
      loginAbortRef.current = null;
      setMode('input');
    }
  }, [flash, saveCreds, settings.hostId, updateSettings]);

  const doLogout = useCallback(async () => {
    const rec = credsRef.current.chatgpt;
    if (!rec?.access_token) {
      flash('You are not connected to ChatGPT.');
      return;
    }
    const { revoked } = await logout(rec);
    saveCreds({ ...credsRef.current, chatgpt: { ...rec, access_token: undefined, refresh_token: undefined, expires_at: undefined } });
    if (settings.provider === 'chatgpt') updateSettings({ provider: 'deepseek', model: 'deepseek-flash' });
    flash(
      revoked
        ? 'Disconnected from ChatGPT.'
        : 'The local session was removed, but OpenAI did not confirm the revocation. You can disconnect the app in ChatGPT Settings > Security.',
      revoked ? 'ok' : 'error',
      10000,
    );
  }, [flash, saveCreds, settings.provider, updateSettings]);

  // ---------- Commands ----------
  const startNewChat = useCallback(() => {
    if (streaming) return flash('Wait for the reply to finish, or press Esc to stop it.', 'error');
    setCurrent(newChat());
    setScroll(0);
    setMode('input');
  }, [flash, streaming]);

  const runCommand = useCallback(
    (cmd: Command) => {
      switch (cmd.kind) {
        case 'new':
          return startNewChat();
        case 'model':
          return void openPicker();
        case 'key':
          setKeyPrompt({ provider: cmd.provider, value: '' });
          return setMode('prompt');
        case 'login':
          return void doLogin();
        case 'logout':
          return void doLogout();
        case 'thinking': {
          const v = cmd.value ?? !settings.thinking;
          updateSettings({ thinking: v });
          return flash(`DeepSeek thinking ${v ? 'on' : 'off'}.`, 'ok');
        }
        case 'effort':
          updateSettings({ effort: cmd.value });
          return flash(`Thinking effort: ${cmd.value}.`, 'ok');
        case 'system':
          updateSettings({ systemPrompt: cmd.text });
          return flash(cmd.text ? 'System prompt saved.' : 'System prompt cleared.', 'ok');
        case 'currency':
          if (cmd.value === undefined) {
            const c = settings.currency;
            return flash(c ? `Costs also shown in ${c.code}: 1 USD = ${c.rate} ${c.code}` : 'Costs are shown in USD only. Example: /currency EUR 0.92');
          }
          if (cmd.value === null) {
            updateSettings({ currency: undefined });
            return flash('Costs are shown in USD only.', 'ok');
          }
          updateSettings({ currency: cmd.value });
          return flash(`Costs also shown in ${cmd.value.code}: 1 USD = ${cmd.value.rate} ${cmd.value.code}`, 'ok');
        case 'delete':
          if (!current.messages.length) return flash('This chat is already empty.');
          return setMode('confirm');
        case 'help':
          return setMode('help');
        case 'quit':
          return onQuit();
        case 'error':
          return flash(cmd.message, 'error');
      }
    },
    [current.messages.length, doLogin, doLogout, flash, onQuit, openPicker, settings.currency, settings.thinking, startNewChat, updateSettings],
  );

  const onSubmit = useCallback(
    (raw: string) => {
      const text = raw.trim();
      setInput('');
      if (!text) return;
      const cmd = parseCommand(text);
      if (cmd) return runCommand(cmd);
      void sendMessage(text);
    },
    [runCommand, sendMessage],
  );

  const saveKey = (value: string) => {
    if (!keyPrompt) return;
    const key = value.trim();
    setKeyPrompt(null);
    setMode('input');
    if (!key) return flash('No key entered.', 'error');
    const p = keyPrompt.provider;
    saveCreds({ ...credsRef.current, [p]: { apiKey: key } });
    if (p === 'deepseek') {
      if (settings.provider !== 'deepseek' && !isConfigured(settings.provider, credsRef.current)) updateSettings({ provider: 'deepseek', model: 'deepseek-flash' });
      flash('DeepSeek key saved. You can start typing right away.', 'ok');
    } else {
      flash('OpenAI key saved. Pick a model to use it.', 'ok');
      void openPicker();
    }
  };

  // ---------- Layout ----------
  const cols = Math.max(40, size.cols);
  const rows = Math.max(12, size.rows);
  const sidebarW = cols >= 90 ? 28 : 0;
  const rightW = cols - sidebarW;
  const innerW = rightW - 4;
  const inputLines = mode === 'input' ? visibleInputLines(input, innerW - 2, 5) : 1;
  const inputBoxH = inputLines + 2;
  const mainH = rows - 2; // status bar + one spare row that keeps Ink from flickering
  const noticeLines = notice ? wrapLines(notice.text, rightW - 1).slice(0, 3).map((l) => ` ${l}`) : [];
  const noticeH = noticeLines.length;
  const chatBoxH = Math.max(5, mainH - inputBoxH - noticeH);
  const chatInnerH = Math.max(2, chatBoxH - 3);

  const lines = useMemo(
    () => buildChatLines(current.messages, { width: innerW, showReasoning, streamingIndex, currency: settings.currency }),
    [current.messages, innerW, showReasoning, streamingIndex, settings.currency],
  );
  const maxScroll = Math.max(0, lines.length - chatInnerH);
  const effScroll = Math.min(scroll, maxScroll);
  const start = Math.max(0, lines.length - chatInnerH - effScroll);
  const visible = lines.slice(start, start + chatInnerH);

  const sidebarItems = useMemo(() => [{ id: '__new', title: '+ New chat' }, ...chats.map((c) => ({ id: c.id, title: c.title }))], [chats]);

  // ---------- Keyboard ----------
  useInput((inp, key) => {
    if (key.ctrl && inp === 'c') {
      abortRef.current?.abort();
      loginAbortRef.current?.abort();
      onQuit();
      return;
    }
    if (mode === 'login') {
      if (key.escape) loginAbortRef.current?.abort();
      return;
    }
    if (mode === 'prompt') {
      if (key.escape) {
        setKeyPrompt(null);
        setMode('input');
      }
      return;
    }
    if (mode === 'confirm') {
      if (inp === 'y' || inp === 'Y') {
        deleteChat(current.id);
        setCurrent(newChat());
        refreshChats();
        setMode('input');
        flash('Chat deleted.', 'ok');
      } else if (inp === 'n' || inp === 'N' || key.escape) setMode('input');
      return;
    }
    if (mode === 'help') {
      if (key.escape || key.return || inp === 'q') setMode('input');
      return;
    }
    if (mode === 'picker') {
      if (key.escape) setMode('input');
      else if (key.upArrow) movePicker(-1);
      else if (key.downArrow) movePicker(1);
      else if (key.return) {
        const it = picker.items[picker.index];
        if (it?.kind === 'model') {
          updateSettings({ provider: it.model.provider, model: it.model.id });
          flash(`Model: ${PROVIDERS[it.model.provider].label} · ${it.model.label}`, 'ok');
        }
        setMode('input');
      }
      return;
    }

    if (key.escape) {
      if (abortRef.current) abortRef.current.abort();
      else if (mode === 'sidebar') setMode('input');
      return;
    }
    if (key.ctrl && inp === 'n') return startNewChat();
    if (key.ctrl && inp === 'p') return void openPicker();
    if (key.ctrl && inp === 't') return runCommand({ kind: 'thinking' });
    if (key.ctrl && inp === 'r') return setShowReasoning((s) => !s);
    if (key.tab && sidebarW > 0) {
      setMode((m) => (m === 'sidebar' ? 'input' : 'sidebar'));
      setSidebarIndex(Math.max(0, sidebarItems.findIndex((it) => it.id === current.id)));
      return;
    }
    if (key.pageUp) return setScroll((s) => Math.min(maxScroll, s + Math.max(1, chatInnerH - 2)));
    if (key.pageDown) return setScroll((s) => Math.max(0, s - Math.max(1, chatInnerH - 2)));

    if (mode === 'sidebar') {
      if (key.upArrow) setSidebarIndex((i) => Math.max(0, i - 1));
      else if (key.downArrow) setSidebarIndex((i) => Math.min(sidebarItems.length - 1, i + 1));
      else if (key.return) {
        const it = sidebarItems[sidebarIndex];
        if (!it) return;
        if (streaming) return flash('You can\'t switch chats while a reply is streaming.', 'error');
        if (it.id === '__new') startNewChat();
        else {
          const c = chats.find((x) => x.id === it.id);
          if (c) setCurrent(c);
          setScroll(0);
        }
        setMode('input');
      }
      return;
    }
    if (mode === 'input') {
      if (key.upArrow) setScroll((s) => Math.min(maxScroll, s + 3));
      else if (key.downArrow) setScroll((s) => Math.max(0, s - 3));
    }
  });

  // ---------- Views ----------
  const meta = PROVIDERS[settings.provider];
  const configured = isConfigured(settings.provider, credsRef.current);
  const chatCost = current.messages.reduce((sum, m) => sum + (m.costUsd ?? 0), 0);
  const hasCost = current.messages.some((m) => m.costUsd !== undefined);

  const welcome = (): string[] => {
    const out: string[] = [];
    out.push('');
    out.push(chalk.bold.cyan(`  ${APP_DISPLAY_NAME}`) + chalk.gray('  ·  ChatGPT, DeepSeek and more in one terminal'));
    out.push('');
    out.push(chalk.bold('  Connections'));
    for (const id of PROVIDER_ORDER) {
      const p = PROVIDERS[id];
      const ok = isConfigured(id, credsRef.current);
      const extra = id === 'chatgpt' && ok && credsRef.current.chatgpt?.email ? chalk.gray(` (${credsRef.current.chatgpt.email})`) : '';
      out.push(ok ? `   ${chalk.green('✓')} ${p.label}${extra}` : `   ${chalk.gray('○')} ${p.label.padEnd(24)}${chalk.yellow(p.setupCmd.padEnd(20))}${chalk.gray(p.setupWhere)}`);
    }
    out.push('');
    out.push(chalk.gray('  Type a message and press Enter. ctrl+p switches models, /help lists all commands.'));
    return out.flatMap((l) => wrapLines(l, innerW));
  };

  const helpLines = (): string[] => {
    const out = [chalk.bold.cyan('Commands'), ''];
    for (const [c, d] of COMMAND_HELP) out.push(`  ${chalk.yellow(c.padEnd(24))} ${d}`);
    out.push('', chalk.bold.cyan('Shortcuts'), '');
    const keys: [string, string][] = [
      ['enter', 'send  (alt+enter: new line)'],
      ['ctrl+p', 'pick a model'],
      ['ctrl+n', 'new chat'],
      ['ctrl+t', 'toggle thinking mode'],
      ['ctrl+r', 'show/hide the thinking'],
      ['tab', 'go to the chat list'],
      ['↑ ↓ / pgup pgdn', 'scroll messages'],
      ['esc', 'stop the reply / close'],
      ['ctrl+c', 'quit'],
    ];
    for (const [k, d] of keys) out.push(`  ${chalk.yellow(k.padEnd(24))} ${d}`);
    out.push('', chalk.gray('Press Esc to close'));
    return out.flatMap((l) => wrapLines(l, innerW)).slice(0, chatInnerH);
  };

  const pickerLines = (): string[] => {
    if (picker.loading) return [chalk.gray('Loading models…')];
    const out: string[] = [];
    let selectedLine = 0;
    picker.items.forEach((it, i) => {
      if (it.kind === 'header') {
        if (out.length) out.push('');
        out.push(chalk.bold(it.label) + (it.hint ? chalk.gray(`  ${it.hint}`) : ''));
        return;
      }
      const m = it.model;
      const isCur = m.provider === settings.provider && m.id === settings.model;
      const label = `${isCur ? '●' : ' '} ${m.label}${m.label !== m.id ? chalk.gray(`  ${m.id}`) : ''}${m.note ? chalk.gray(` · ${m.note}`) : ''}`;
      if (i === picker.index) {
        selectedLine = out.length;
        out.push(chalk.cyan(`› ${label}`));
      } else out.push(`  ${label}`);
    });
    out.push('', chalk.gray('↑ ↓ select · enter confirm · esc close'));
    // Keep the selected line in view
    const from = Math.max(0, Math.min(selectedLine - Math.floor(chatInnerH / 2), out.length - chatInnerH));
    return out.slice(from, from + chatInnerH).map((l) => truncate(l, innerW + 20));
  };

  let panel: React.ReactNode;
  if (mode === 'help') panel = <Text>{helpLines().join('\n')}</Text>;
  else if (mode === 'picker') panel = <Text>{pickerLines().join('\n')}</Text>;
  else if (mode === 'prompt' && keyPrompt) {
    const p = PROVIDERS[keyPrompt.provider];
    panel = (
      <Box flexDirection="column">
        <Text bold>{p.label} API key</Text>
        <Text color="gray">{wrapLines(`Paste your key and press Enter (Esc to cancel). The key is stored only on this computer. ${p.setupWhere}`, innerW).join('\n')}</Text>
        <Text> </Text>
        <Box borderStyle="round" borderColor="cyan" paddingX={1} width={Math.min(innerW, 70)}>
          <TextInput
            value={keyPrompt.value}
            onChange={(v) => setKeyPrompt({ ...keyPrompt, value: v })}
            onSubmit={saveKey}
            focus
            mask
            width={Math.min(innerW, 70) - 4}
            maxLines={1}
          />
        </Box>
      </Box>
    );
  } else if (mode === 'login') {
    panel = (
      <Box flexDirection="column">
        <Text bold>Sign in with ChatGPT</Text>
        <Text color="gray">{wrapLines('Sign in with your ChatGPT account in the browser page that opened, and allow this app to use your plan. Press Esc to cancel.', innerW).join('\n')}</Text>
        <Text> </Text>
        {loginUrl ? (
          <Text>{wrapLines(chalk.gray('If your browser did not open, copy this address into it:\n') + chalk.blue(loginUrl), innerW).slice(0, chatInnerH - 4).join('\n')}</Text>
        ) : (
          <Text color="gray">Preparing…</Text>
        )}
      </Box>
    );
  } else if (mode === 'confirm') {
    panel = (
      <Text>
        {`${chalk.bold(`Delete "${current.title}"?`)}\n\n${chalk.gray('This cannot be undone.  ')}${chalk.yellow('y')} yes · ${chalk.yellow('n')} no`}
      </Text>
    );
  } else {
    panel = <Text>{(current.messages.length ? visible : welcome()).join('\n')}</Text>;
  }

  const headerRight = `${meta.label.replace(/ \(.*\)$/, '')} · ${settings.model}`;
  const header = spread(chalk.bold(current.messages.length ? current.title : 'New chat'), chalk.gray(headerRight), innerW);

  const statusRight = [
    configured ? chalk.green('●') : chalk.red('●'),
    `${meta.label} · ${settings.model}`,
    meta.supportsThinking ? `thinking: ${settings.thinking ? `on (${settings.effort})` : 'off'}` : '',
    hasCost ? `this chat ${formatCost(chatCost, settings.currency)}` : '',
    effScroll > 0 ? chalk.yellow(`↑ ${effScroll} lines up`) : '',
  ]
    .filter(Boolean)
    .join(chalk.gray('  '));
  const statusLeft = chalk.gray(
    streaming ? 'esc stop · ctrl+r thinking' : mode === 'sidebar' ? '↑↓ select · enter open · tab back' : 'ctrl+p model · ctrl+n new · tab chats · /help',
  );

  return (
    <Box flexDirection="column" width={cols} height={rows - 1}>
      <Box flexDirection="row" height={mainH}>
        {sidebarW > 0 && (
          <Box flexDirection="column" width={sidebarW} borderStyle="round" borderColor={mode === 'sidebar' ? 'cyan' : 'gray'} paddingX={1}>
            <Text bold>Chats</Text>
            <Text> </Text>
            {(() => {
              const listH = mainH - 4;
              const sel = mode === 'sidebar' ? sidebarIndex : sidebarItems.findIndex((it) => it.id === current.id);
              const from = Math.max(0, Math.min(sel - listH + 1, sidebarItems.length - listH));
              return sidebarItems.slice(Math.max(0, from), Math.max(0, from) + listH).map((it, i) => {
                const idx = Math.max(0, from) + i;
                const isCurrent = it.id === current.id;
                const label = truncate(it.title, sidebarW - 7);
                const text = `${isCurrent ? '●' : ' '} ${label}`;
                if (mode === 'sidebar' && idx === sidebarIndex) return <Text key={it.id} inverse wrap="truncate">{text}</Text>;
                return (
                  <Text key={it.id} wrap="truncate" color={it.id === '__new' ? 'cyan' : isCurrent ? 'white' : 'gray'}>
                    {text}
                  </Text>
                );
              });
            })()}
          </Box>
        )}
        <Box flexDirection="column" width={rightW}>
          <Box flexDirection="column" height={chatBoxH} borderStyle="round" borderColor="gray" paddingX={1}>
            <Text>{header}</Text>
            <Box flexDirection="column" height={chatInnerH} overflow="hidden">
              {panel}
            </Box>
          </Box>
          {notice && (
            <Text color={notice.tone === 'error' ? 'red' : notice.tone === 'ok' ? 'green' : 'yellow'}>{noticeLines.join('\n')}</Text>
          )}
          <Box borderStyle="round" borderColor={mode === 'input' ? 'cyan' : 'gray'} paddingX={1} height={inputBoxH}>
            <Text color="cyan">{'› '}</Text>
            <Box flexGrow={1}>
            <TextInput
              value={input}
              onChange={setInput}
              onSubmit={onSubmit}
              focus={mode === 'input'}
              width={innerW - 2}
              maxLines={5}
              placeholder={configured ? `Message ${meta.label.replace(/ \(.*\)$/, '')}… (/ for commands)` : `Type ${meta.setupCmd} to get started`}
            />
            </Box>
          </Box>
        </Box>
      </Box>
      <Text>{spread(` ${statusLeft}`, `${statusRight} `, cols)}</Text>
    </Box>
  );
}
