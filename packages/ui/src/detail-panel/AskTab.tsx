import type { FormEvent } from "react";
import { FileCode2, Send } from "lucide-react";
import { RichProse } from "../RichProse.js";
import type { PrototypeDataset } from "../types.js";
import { SectionHeading } from "./primitives.js";

export interface AskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  fileIds?: string[];
}

export function AskTab({
  dataset,
  messages,
  starterQuestions,
  askInput,
  onAskInputChange,
  onSubmitAsk,
  onSelectFileOverview,
}: {
  dataset: PrototypeDataset;
  messages: AskMessage[];
  starterQuestions: string[];
  askInput: string;
  onAskInputChange: (value: string) => void;
  onSubmitAsk: (question: string) => void;
  onSelectFileOverview: (fileId: string) => void;
}) {
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto">
        {messages.length === 0 ? (
          <div>
            <div className="border-b border-white/[0.08] px-4 py-3">
              <div className="text-[0.8125rem] font-medium text-zinc-100">
                Ask about {dataset.repoName}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500">
                Graph-grounded answers. Select any file chip to inspect it.
              </p>
            </div>
            <SectionHeading title="Starter questions" />
            {starterQuestions.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => onSubmitAsk(q)}
                className="flex h-8 w-full items-center border-b border-white/[0.06] px-4 text-left font-mono text-xs text-zinc-300 transition-colors hover:bg-white/[0.04] hover:text-emerald-300 active:scale-[0.98]"
              >
                <span className="truncate">{q}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {messages.map((msg) => (
              <div key={msg.id} className="px-4 py-3 text-xs">
                <div className="mb-1 text-[0.6875rem] font-medium text-zinc-500">
                  {msg.role === "user" ? "You" : "TraceFlow"}
                </div>
                {msg.role === "assistant" ? (
                  <RichProse
                    text={msg.text}
                    dataset={dataset}
                    onSelectNode={onSelectFileOverview}
                  />
                ) : (
                  <p className="text-[0.8125rem] text-zinc-200">{msg.text}</p>
                )}
                {msg.fileIds && msg.fileIds.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.fileIds.map((fid) => (
                      <button
                        key={fid}
                        type="button"
                        onClick={() => onSelectFileOverview(fid)}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs text-emerald-200 transition-colors hover:bg-emerald-500/20 active:scale-[0.98]"
                      >
                        <FileCode2 className="h-3 w-3 text-emerald-400" />
                        {fid.replace(/^file:/, "")}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSubmitAsk(askInput);
        }}
        className="border-t border-white/[0.08] p-3"
      >
        <div className="flex h-8 items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] px-2.5 focus-within:border-emerald-400/50">
          <input
            type="text"
            value={askInput}
            onChange={(e) => onAskInputChange(e.target.value)}
            placeholder="Ask about routes, blast radius, cycles…"
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!askInput.trim()}
            aria-label="Send question"
            className="rounded p-1 text-emerald-400 transition-colors hover:bg-emerald-500/15 disabled:opacity-40 active:scale-[0.98]"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
}
