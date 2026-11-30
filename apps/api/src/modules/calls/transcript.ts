// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A call's transcript from its chunks (spec C3 "Finaliser").
//
// Every participant records their own microphone in ~30 s chunks that overlap
// the previous one by about a second (the dictation pattern), so the words of
// that second come back at the end of one chunk and the start of the next. The
// join below is the server copy of the web's dictation join
// (apps/web/src/modules/assist/dictation-join.ts; the api never imports web
// code): the longest run of tokens that ends one piece and starts the next,
// compared without case or punctuation, at most MAX_OVERLAP_TOKENS.
//
// Lines are ordered across speakers by capture time (`captured_at_ms`, server
// clock), each speaker's seam repeat dropped against that speaker's previous
// chunk, and one speaker's consecutive chunks merged into one line. A chunk
// that never became text (failed for good, or still pending at the
// finaliser's cap) is "[inaudible]" for its span. A guest's words are fenced
// as outside text, so an agent reading the transcript treats them as data.
import { wrapExternalContent } from "~/lib/external-content"

/** The most tokens one seam may drop. */
export const MAX_OVERLAP_TOKENS = 8

/** What a span that never became text reads as. */
export const INAUDIBLE = "[inaudible]"

function comparable(token: string): string {
  return token.toLocaleLowerCase().replace(/[\p{P}\p{S}]/gu, "")
}

function tokensOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

/** How many leading tokens of `next` repeat the trailing tokens of `prev`. */
function overlapOf(prev: string[], next: string[]): number {
  const most = Math.min(MAX_OVERLAP_TOKENS, prev.length, next.length)
  for (let k = most; k > 0; k--) {
    let same = true
    for (let i = 0; i < k && same; i++) {
      same = comparable(prev[prev.length - k + i] as string) === comparable(next[i] as string)
    }
    if (same) return k
  }
  return 0
}

/** The pieces of one take, in order, as one text with each seam's repeat dropped. */
export function joinTranscripts(pieces: string[]): string {
  const tokens: string[] = []
  for (const piece of pieces) {
    const next = tokensOf(piece)
    if (next.length === 0) continue
    tokens.push(...next.slice(overlapOf(tokens, next)))
  }
  return tokens.join(" ")
}

export interface TranscriptChunk {
  participantKey: string
  seq: number
  capturedAtMs: number
  durationMs: number
  status: "pending" | "done" | "failed"
  text: string | null
}

export interface Speaker {
  name: string
  guest: boolean
}

export interface TranscriptLine {
  participantKey: string
  speaker: string
  guest: boolean
  /** From the call's start. */
  offsetMs: number
  text: string
}

/**
 * A line as `call_summaries.transcript` stores it: who by identity (the name
 * resolves at read, so an erased person's name is never kept here), the
 * offset from the call's start, the words. A guest's words are stored plain
 * and flagged; each reader fences them for its own audience.
 */
export interface StoredTranscriptLine {
  participantKey: string
  guest: boolean
  offsetMs: number
  text: string
}

export function storedLines(lines: TranscriptLine[]): StoredTranscriptLine[] {
  return lines.map(({ participantKey, guest, offsetMs, text }) => ({
    participantKey,
    guest,
    offsetMs,
    text,
  }))
}

/** The stored lines, defensively (a row written by an older finaliser has none). */
export function asStoredLines(value: unknown): StoredTranscriptLine[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v) => {
    const l = v as Partial<StoredTranscriptLine> | null
    if (!l || typeof l.participantKey !== "string" || typeof l.text !== "string") return []
    return [
      {
        participantKey: l.participantKey,
        guest: l.guest === true,
        offsetMs: typeof l.offsetMs === "number" ? l.offsetMs : 0,
        text: l.text,
      },
    ]
  })
}

const UNKNOWN_SPEAKER: Speaker = { name: "Unknown speaker", guest: false }

/** The transcript's lines, in capture order across speakers. */
export function transcriptLines(
  chunks: TranscriptChunk[],
  speakers: ReadonlyMap<string, Speaker>,
  callStartMs: number,
): TranscriptLine[] {
  // 1. Each speaker's chunks in seq order: drop each seam's repeat.
  const bySpeaker = new Map<string, TranscriptChunk[]>()
  for (const c of chunks)
    bySpeaker.set(c.participantKey, [...(bySpeaker.get(c.participantKey) ?? []), c])
  const pieces: Array<{ chunk: TranscriptChunk; text: string }> = []
  for (const own of bySpeaker.values()) {
    own.sort((a, b) => a.seq - b.seq)
    let tail: string[] = []
    for (const c of own) {
      if (c.status !== "done") {
        pieces.push({ chunk: c, text: INAUDIBLE })
        tail = []
        continue
      }
      const next = tokensOf(c.text ?? "")
      const kept = next.slice(overlapOf(tail, next))
      tail = next
      if (kept.length > 0) pieces.push({ chunk: c, text: kept.join(" ") })
    }
  }
  // 2. Across speakers by capture time; one speaker's run is one line.
  pieces.sort(
    (a, b) =>
      a.chunk.capturedAtMs - b.chunk.capturedAtMs ||
      a.chunk.participantKey.localeCompare(b.chunk.participantKey) ||
      a.chunk.seq - b.chunk.seq,
  )
  const lines: TranscriptLine[] = []
  for (const p of pieces) {
    const last = lines[lines.length - 1]
    if (last && last.participantKey === p.chunk.participantKey) {
      last.text =
        last.text === INAUDIBLE && p.text === INAUDIBLE ? INAUDIBLE : `${last.text} ${p.text}`
      continue
    }
    const who = speakers.get(p.chunk.participantKey) ?? UNKNOWN_SPEAKER
    lines.push({
      participantKey: p.chunk.participantKey,
      speaker: who.name,
      guest: who.guest,
      offsetMs: Math.max(0, p.chunk.capturedAtMs - callStartMs),
      text: p.text,
    })
  }
  return lines
}

function clock(ms: number): string {
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, "0")
  const ss = String(s).padStart(2, "0")
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** The transcript as the call document's Markdown: one paragraph per line. */
export function renderTranscript(lines: TranscriptLine[]): string {
  if (lines.length === 0) return "_Nothing was transcribed._"
  return lines
    .map((l) =>
      l.guest
        ? `**${l.speaker} (guest)** (${clock(l.offsetMs)}):\n${wrapExternalContent(l.text)}`
        : `**${l.speaker}** (${clock(l.offsetMs)}): ${l.text}`,
    )
    .join("\n\n")
}

/** The transcript as the summary model reads it: plain lines, guests fenced. */
export function plainTranscript(lines: TranscriptLine[]): string {
  return lines
    .map((l) =>
      l.guest
        ? `[${clock(l.offsetMs)}] ${l.speaker} (guest): ${wrapExternalContent(l.text)}`
        : `[${clock(l.offsetMs)}] ${l.speaker}: ${l.text}`,
    )
    .join("\n")
}
