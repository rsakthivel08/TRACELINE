import { useState } from 'react';
import { AlertCircle, Check, Copy, Download, Loader2, RotateCw, Send } from 'lucide-react';
import type { ChatMessage, IncidentBundle } from '../types/incident';
import { MarkdownBlock } from './MarkdownBlock';

interface PostmortemChatPanelProps {
  incident: IncidentBundle;
  onSendChatMessage: (question: string) => Promise<void>;
  isChatting: boolean;
  /** Scoped to this incident; null means no error for the active incident. */
  chatError: string | null;
  onRetryChat: () => void;
}

const QUICK_PROMPTS = [
  'What is the blast radius if we deploy this patch right now?',
  'Which exact log line or metric proves this root cause?',
  'What edge cases could still fail under high concurrency?',
];

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function PostmortemChatPanel({
  incident,
  onSendChatMessage,
  isChatting,
  chatError,
  onRetryChat,
}: PostmortemChatPanelProps) {
  const [question, setQuestion] = useState('');
  const [copied, setCopied] = useState(false);

  const postmortemContent = incident.analysis?.postmortemDraft || '';

  async function handleCopy() {
    if (!postmortemContent) return;
    await navigator.clipboard.writeText(postmortemContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function handleDownload() {
    if (!postmortemContent) return;
    const blob = new Blob([postmortemContent], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${incident.id.toLowerCase()}-postmortem.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleSubmit(text: string) {
    const trimmed = text.trim();
    if (!trimmed || isChatting) return;
    setQuestion('');
    await onSendChatMessage(trimmed);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Postmortem Report */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Incident Postmortem Draft
            </h2>
            <p className="text-xs text-slate-500">
              Synthesized from uploaded artifacts, causal analysis, and verification status.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!postmortemContent}
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy raw Markdown
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!postmortemContent}
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Export .md
            </button>
          </div>
        </div>

        <div className="p-5">
          {!postmortemContent ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              Run the investigation to generate a complete Markdown postmortem report for {incident.id}.
            </p>
          ) : (
            <div
              className="bg-slate-50 border border-slate-200 rounded-md p-4 max-h-[520px] overflow-auto pane-scroll"
              aria-label={`Postmortem draft for ${incident.id}`}
            >
              <MarkdownBlock markdown={postmortemContent} />
            </div>
          )}
        </div>
      </section>

      {/* Grounded Investigator Q&A */}
      <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">
            Follow-Up Investigator Q&A
          </h2>
          <p className="text-xs text-slate-500">
            Ask specific questions grounded strictly in {incident.artifacts.length} uploaded artifact(s).
          </p>
        </div>

        <div
          aria-live="polite"
          aria-busy={isChatting}
          className="p-4 space-y-3 max-h-[380px] min-h-[240px] overflow-y-auto pane-scroll bg-slate-50/50"
        >
          {incident.chatHistory.length === 0 ? (
            <div className="space-y-2 py-2">
              <p className="text-xs text-slate-500">
                Suggested verification questions:
              </p>
              <div className="space-y-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={incident.artifacts.length === 0 || isChatting}
                    onClick={() => void handleSubmit(q)}
                    className="w-full text-left px-3 py-2 text-xs text-slate-700 bg-white border border-slate-200 hover:border-blue-500 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            incident.chatHistory.map((msg: ChatMessage) => (
              <div
                key={msg.id}
                className={`p-3 rounded-md text-xs leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-blue-600 text-white ml-6'
                    : 'bg-white border border-slate-200 text-slate-800 mr-4'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1 opacity-80">
                  <p className="font-semibold">
                    {msg.role === 'user' ? 'On-Call Engineer' : 'Traceline'}
                  </p>
                  <time
                    dateTime={msg.timestamp}
                    className="font-mono tabular-nums shrink-0"
                  >
                    {formatTimestamp(msg.timestamp)}
                  </time>
                </div>
                {msg.role === 'assistant' ? (
                  <MarkdownBlock markdown={msg.content} />
                ) : (
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                )}
              </div>
            ))
          )}
          {isChatting && (
            <div className="flex items-center gap-2 text-xs text-slate-500 px-2 py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Checking artifacts...
            </div>
          )}
        </div>

        {chatError && (
          <div
            role="alert"
            className="mx-4 mb-3 px-3 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{chatError}</span>
            </div>
            <button
              type="button"
              disabled={isChatting}
              onClick={onRetryChat}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-800 bg-white border border-red-200 hover:bg-red-100 rounded cursor-pointer disabled:opacity-50"
            >
              <RotateCw className="w-3 h-3" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit(question);
          }}
          className="p-3 border-t border-slate-200 bg-white flex items-center gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              incident.artifacts.length === 0
                ? 'Upload artifacts first...'
                : 'Ask about logs, edge cases, or rollback...'
            }
            disabled={incident.artifacts.length === 0 || isChatting}
            className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={
              !question.trim() || incident.artifacts.length === 0 || isChatting
            }
            aria-label="Send question"
            className="inline-flex items-center justify-center px-3 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md cursor-pointer disabled:cursor-not-allowed"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </form>
      </section>
    </div>
  );
}
