// 入力: whatnext が起動したセッションから受けるフックと OTel の値(メモリにだけ持つ)。

import {instructionText, leadLine, toolTarget} from './text.js';
import type {TranscriptFacts} from './transcript.js';

export interface HookFacts {
  prompt?: {text: string; at: number};
  stop?: {at: number; text?: string};
  failure?: {at: number; error?: string};
  permission?: {at: number; target: string};
  question?: {at: number; text: string};
  /** 今のターンが始まった時刻。指示でない prompt(タスクの通知)でも進む。 */
  turnAt?: number;
}

export type HookListener = (sid: string, event: string) => void;

export class HookStore {
  private bySid = new Map<string, HookFacts>();
  private ctx = new Map<string, number>();
  private listeners: HookListener[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  onEvent(l: HookListener): void {
    this.listeners.push(l);
  }

  get(sid: string): HookFacts | undefined {
    return this.bySid.get(sid);
  }

  ctxOf(sid: string): number | undefined {
    return this.ctx.get(sid);
  }

  /** フックの入力(JSON)を1つ受ける。 */
  receiveHook(body: unknown): void {
    if (!body || typeof body !== 'object') return;
    const b = body as Record<string, unknown>;
    const sid = b.session_id;
    const event = b.hook_event_name;
    if (typeof sid !== 'string' || typeof event !== 'string') return;
    const at = this.now();
    const f = this.bySid.get(sid) ?? {};
    switch (event) {
      case 'UserPromptSubmit': {
        // タスクの通知(`<task-notification>` で始まる本文)なども UserPromptSubmit で届く。
        // 会話記録の側と同じく指示に数えず、前の指示の値を残す。ただし新しいターンは始まるので、
        // 境を進めて前のターンの終わりの値を消す(#361)。
        const text = typeof b.prompt === 'string' ? instructionText(b.prompt) : undefined;
        if (typeof b.prompt !== 'string' || text !== undefined) f.prompt = text !== undefined ? {text, at} : undefined;
        f.turnAt = typeof b.prompt === 'string' ? at : undefined;
        f.stop = undefined;
        f.failure = undefined;
        f.permission = undefined;
        f.question = undefined;
        break;
      }
      case 'Stop': {
        const msg = typeof b.last_assistant_message === 'string' ? b.last_assistant_message : '';
        f.stop = {at, text: leadLine(msg)};
        break;
      }
      case 'StopFailure': {
        const msg = typeof b.last_assistant_message === 'string' ? leadLine(b.last_assistant_message) : undefined;
        const code = typeof b.error === 'string' ? b.error : undefined;
        f.failure = {at, error: msg ?? code};
        break;
      }
      case 'PermissionRequest':
        f.permission = {at, target: toolTarget(String(b.tool_name ?? ''), b.tool_input)};
        break;
      case 'PreToolUse': {
        if (b.tool_name !== 'AskUserQuestion') return;
        const q = (b.tool_input as {questions?: {question?: string}[]} | undefined)?.questions?.[0]?.question;
        if (q) f.question = {at, text: q};
        break;
      }
      default:
        return;
    }
    this.bySid.set(sid, f);
    for (const l of this.listeners) l(sid, event);
  }

  /** OTLP/HTTP(JSON)の logs を1つ受け、本体のターンの api_request から CTX を取る。 */
  receiveLogs(body: unknown): void {
    const resourceLogs = (body as {resourceLogs?: unknown[]} | undefined)?.resourceLogs;
    if (!Array.isArray(resourceLogs)) return;
    for (const rl of resourceLogs) {
      const resAttrs = attrs((rl as {resource?: {attributes?: unknown}})?.resource?.attributes);
      for (const sl of ((rl as {scopeLogs?: unknown[]}).scopeLogs ?? []) as {logRecords?: unknown[]}[]) {
        for (const rec of (sl.logRecords ?? []) as {attributes?: unknown; body?: {stringValue?: string}}[]) {
          const a = {...resAttrs, ...attrs(rec.attributes)};
          const name = String(a['event.name'] ?? rec.body?.stringValue ?? '');
          if (!name.endsWith('api_request')) continue;
          const sid = a['session.id'];
          const source = String(a.query_source ?? '');
          if (typeof sid !== 'string' || !source.startsWith('repl_main_thread')) continue;
          const n = (k: string) => Number(a[k] ?? 0) || 0;
          this.ctx.set(sid, n('input_tokens') + n('cache_read_tokens') + n('cache_creation_tokens'));
        }
      }
    }
  }

  forget(keep: ReadonlySet<string>): void {
    for (const k of this.bySid.keys()) if (!keep.has(k)) this.bySid.delete(k);
    for (const k of this.ctx.keys()) if (!keep.has(k)) this.ctx.delete(k);
  }
}

function attrs(list: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(list)) return out;
  for (const kv of list as {key?: string; value?: Record<string, unknown>}[]) {
    if (!kv?.key || !kv.value) continue;
    const v = kv.value;
    out[kv.key] = v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue;
  }
  return out;
}

/** 補う値(段と並びに渡す形)。フックの値を主にし、今のターンの値がないときに会話記録で補う。 */
export interface Supplied {
  prompt?: {text: string; at: number};
  haltAt?: number;
  permission?: string;
  question?: string;
  error?: string;
  lastText?: string;
  ctx?: number;
}

/** 会話記録の指示の時刻を、フックの指示の時刻より前にどこまで認めるか(DESIGN.md「機能ごとの入力の出どころ」)。 */
const SLACK = 2000;

export function supplement(
  hook: HookFacts | undefined,
  tr: TranscriptFacts | undefined,
  ctx: number | undefined,
): Supplied {
  const hp = hook?.prompt?.at;
  const tp = tr?.prompt?.at;
  // 今のターンの始まりはフックの UserPromptSubmit(指示でない通知も含む。#361)。
  const ht = hook?.turnAt ?? hp;
  // 会話記録のターンの始まり(指示の行か、ターンを始めた通知の行)。
  const tt = tr?.turnAt ?? tp;
  // フックの値は今のターンの始まりより後のものだけ。会話記録にそれより新しいターンの始まりがあれば
  // (フックを受けていない指示や通知)、そちらで引く。許容は付けない。同じターンのフックの値は、
  // 会話記録のターンの始まりの行の時刻より後に受ける。許容を付けると、新しいターンの始まりの直前に受けた
  // 前のターンの値(Stop の応答など)が、今のターンの値として出る。
  const floor = Math.max(ht ?? -Infinity, tt ?? -Infinity);
  const fresh = (at: number | undefined) => at !== undefined && at >= floor;
  // 会話記録の値は、会話記録のターンの始まりが、フックのターンの始まりの2秒前以降のときだけ使う。
  // 通知で始まったターンでも、会話記録が同じ通知の行で境を引いていれば今のターンの値で、
  // 引いていなければ(通知の行をまだ読んでいない、`turnOrigin` を書かない版)前のターンの値なので使わない。
  const trCurrent = tr !== undefined && (ht === undefined ? true : tt !== undefined && tt >= ht - SLACK);
  const out: Supplied = {};
  if (ctx !== undefined) out.ctx = ctx;

  if (hook?.prompt && (tp === undefined || hook.prompt.at >= tp - SLACK)) out.prompt = hook.prompt;
  else if (tr?.prompt) out.prompt = tr.prompt;

  const hookHalt = [hook?.stop?.at, hook?.failure?.at, hook?.permission?.at, hook?.question?.at].filter(fresh);
  if (hookHalt.length > 0) out.haltAt = Math.max(...(hookHalt as number[]));
  else if (trCurrent && tr?.haltAt !== undefined) out.haltAt = tr.haltAt;

  const pick = <T>(hv: {at: number} | undefined, value: T | undefined, trv: T | undefined): T | undefined =>
    hv && fresh(hv.at) && value !== undefined ? value : trCurrent ? trv : undefined;

  out.lastText = pick(hook?.stop, hook?.stop?.text, tr?.lastText);
  out.error = pick(hook?.failure, hook?.failure?.error, tr?.error);
  out.question = pick(hook?.question, hook?.question?.text, tr?.question);
  const permHook = hook?.permission && fresh(hook.permission.at) ? hook.permission : undefined;
  out.permission = permHook ? permHook.target : trCurrent ? tr?.permission : undefined;
  for (const k of Object.keys(out) as (keyof Supplied)[]) if (out[k] === undefined) delete out[k];
  return out;
}
