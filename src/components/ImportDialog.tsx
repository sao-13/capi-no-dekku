import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from './Dialog';
import {
  BACKUP_MAX_BYTES,
  parseBackup,
  planBackupImport,
  planTextImport,
  writeBackupImages,
  type ImportCounts,
  type TextTarget,
} from '../lib/importExport';
import { detectOptions, parseText, TEXT_MAX_BYTES, type CardSep, type TermSep, type UnreadableReason } from '../lib/textImport';
import { clozeAllRevealed, plainText } from '../lib/markup';
import { useAccount } from '../lib/auth';
import type { OpenedAnki } from '../lib/anki/importAnki';
import { deckPath } from '../lib/deckStats';
import { plural, todayKey } from '../lib/dates';
import { importData, useData } from '../lib/store';
import { showToast } from '../lib/toast';
import { ding } from '../lib/sound';
import type { Card, Id, StudyPlan } from '../lib/types';
import './ImportDialog.css';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Opened from a deck page: text imports go into this deck. */
  deckId?: Id;
}

export function ImportDialog({ open, onClose, deckId }: Props) {
  return (
    <Dialog open={open} onClose={onClose} title="Import cards">
      {/* A fresh form each time it opens. */}
      {open && <ImportForm onClose={onClose} deckId={deckId} />}
    </Dialog>
  );
}

const NEW_DECK = '__new';
const PREVIEW_ROWS = 20;
const NAME_MAX = 80;

const REASON: Record<UnreadableReason, string> = {
  'empty-front': 'no question',
  'empty-back': 'no answer',
  'too-long': 'too long',
  'too-many': 'over the 10,000 card limit',
};

type SepKind = 'tab' | 'comma' | 'semicolon' | 'newline' | 'blankline' | 'custom';
const kindOf = (sep: TermSep | CardSep): SepKind => (typeof sep === 'string' ? sep : 'custom');

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <span className="field-label" id={id}>
        {label}
      </span>
      <div className="segmented import-segmented" role="group" aria-labelledby={id}>
        {options.map(([v, text]) => (
          <button key={v} type="button" className="segmented-option" aria-pressed={value === v} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function summary(counts: ImportCounts, unreadable: { line: number; reason: UnreadableReason }[], backup: boolean): string {
  const parts = [plural(counts.cards, 'new card')];
  if (backup && counts.decks) parts.push(plural(counts.decks, 'new deck'));
  if (counts.duplicates) parts.push(`${plural(counts.duplicates, 'duplicate')} skipped`);
  if (counts.alreadyThere) parts.push(`${counts.alreadyThere} already in your decks`);
  const bad = backup ? counts.unreadable : unreadable.length;
  if (bad) {
    const shown = unreadable.slice(0, 3).map((u) => `line ${u.line}: ${REASON[u.reason]}`);
    const more = unreadable.length > 3 ? `; ${unreadable.length - 3} more` : '';
    const detail = shown.length ? ` (${shown.join('; ')}${more})` : '';
    parts.push(`${plural(bad, backup ? 'record' : 'row')} couldn’t be read${detail}`);
  }
  return `${parts.join(', ')}.`;
}

const preview = (text: string, cloze: boolean) =>
  plainText((cloze ? clozeAllRevealed(text) : text).replace(/!\[[^\]\n]*\]\(img:[A-Za-z0-9_-]+\)/g, '[picture]'));

function previewCell(card: Card, side: 'front' | 'back'): string {
  if (side === 'front' && card.type === 'occlusion') {
    const head = preview(card.front, false);
    return `${head ? `${head}\n` : ''}[picture with ${plural(card.occlusion?.masks.length ?? 0, 'hidden part')}]`;
  }
  return preview(card[side], card.type === 'cloze');
}

/** Account sync stops at this many cards (the server's limit). */
const ACCOUNT_CARD_LIMIT = 20000;

type AnkiModule = typeof import('../lib/anki/importAnki');
type AnkiState = { status: 'opening'; name: string } | { status: 'ready'; name: string; opened: OpenedAnki; mod: AnkiModule };

function ankiErrorText(err: unknown): string {
  const reason = (err as { reason?: string } | null)?.reason;
  if (reason === 'not-anki') return 'This file isn’t an Anki deck. In Anki, choose File › Export and save it as an Anki Deck Package (.apkg).';
  if (reason === 'empty') return 'This Anki deck has no cards to import.';
  return 'This Anki deck couldn’t be opened. Try exporting it from Anki again, with “Support older Anki versions” ticked.';
}

const listNames = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** A text import into a new deck, waiting for its study plan. */
export interface PlanRequest {
  count: number;
  deckName: string;
  finish: (studyPlan: StudyPlan) => void;
}

interface FormProps {
  /** Cancel. */
  onClose: () => void;
  /** After importing; defaults to onClose. */
  onDone?: () => void;
  deckId?: Id;
  /** My decks: a text import into a new deck, or an Anki deck, asks for a study plan first, so its button says Next. */
  onNext?: (request: PlanRequest) => void;
}

export function ImportForm({ onClose, onDone = onClose, deckId, onNext }: FormProps) {
  const data = useData();
  const navigate = useNavigate();
  const ids = { file: useId(), fileError: useId(), paste: useId(), pasteError: useId(), dest: useId(), name: useId(), nameError: useId(), custom: useId(), customCard: useId() };

  const [source, setSource] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const [termSep, setTermSep] = useState<TermSep | null>(null);
  const [cardSep, setCardSep] = useState<CardSep | null>(null);
  const [keepProgress, setKeepProgress] = useState(true);
  const [dest, setDest] = useState<string>(NEW_DECK);
  const [name, setName] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [anki, setAnki] = useState<AnkiState | null>(null);
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const account = useAccount();
  /** Pictures saved for the open Anki file; removed again if its cards never go in. */
  const saved = useRef<{ result: Awaited<ReturnType<AnkiModule['saveAnkiImages']>>; mod: AnkiModule; imported: boolean } | null>(null);
  const pickToken = useRef(0);
  const discardSaved = () => {
    const s = saved.current;
    saved.current = null;
    if (s && !s.imported) s.mod.discardImages(s.result.ids);
  };
  useEffect(() => discardSaved, []);

  const targetDeck = deckId ? data.decks.find((d) => d.id === deckId) : undefined;
  const rawText = source === 'file' ? (file?.text ?? '') : pasted;
  const fileName = source === 'file' ? file?.name : undefined;
  const pasteTooBig = source === 'paste' && pasted.length > TEXT_MAX_BYTES;

  // Typing re-parses after a short pause; a picked file shows at once.
  const [text, setText] = useState(rawText);
  useEffect(() => {
    if (source === 'file') {
      setText(rawText);
      return;
    }
    const timer = window.setTimeout(() => setText(rawText), 150);
    return () => window.clearTimeout(timer);
  }, [rawText, source]);

  const backupResult = useMemo(
    () => (source === 'file' && file && /\.json$/i.test(file.name) ? parseBackup(file.text) : null),
    [source, file],
  );
  const ankiReady = source === 'file' && anki?.status === 'ready' ? anki : null;
  const ankiOpening = source === 'file' && anki?.status === 'opening';
  const ankiPreview = useMemo(() => (ankiReady ? ankiReady.mod.ankiBackup(ankiReady.opened) : null), [ankiReady]);
  const backup = backupResult?.ok ? backupResult.backup : ankiPreview;
  const backupError = backupResult && !backupResult.ok ? backupResult.message : null;
  const textMode = !backupResult && !pasteTooBig && text.trim() !== '';

  const detected = useMemo(() => detectOptions(text, fileName), [text, fileName]);
  const options = useMemo(() => ({ termSep: termSep ?? detected.termSep, cardSep: cardSep ?? detected.cardSep }), [termSep, cardSep, detected]);
  const parsed = useMemo(() => (textMode ? parseText(text, options) : null), [textMode, text, options]);

  const suggestedName = parsed?.anki?.deckName ?? (fileName ? fileName.replace(/\.[^.]+$/, '') : '');
  const deckName = (name ?? suggestedName).slice(0, NAME_MAX);
  const toNewDeck = !deckId && dest === NEW_DECK;
  const target: TextTarget = deckId ? { deckId } : toNewDeck ? { newDeck: { name: deckName } } : { deckId: dest };

  const plan = useMemo(() => {
    const clock = { today: todayKey(), now: Date.now() };
    if (backup) return planBackupImport(data, backup, { ...clock, keepProgress });
    if (parsed) return planTextImport(data, parsed.rows, target, clock);
    return null;
    // target is rebuilt each render, so depend on its parts.
  }, [data, backup, keepProgress, parsed, deckId, dest, deckName]);

  const deckOptions = useMemo(() => data.decks.map((d) => ({ id: d.id, label: deckPath(data, d) })), [data]);

  async function pickFile(picked: File | undefined) {
    const token = ++pickToken.current;
    setFile(null);
    setFileError(null);
    setTermSep(null);
    setCardSep(null);
    setName(null);
    setAnki(null);
    discardSaved();
    if (!picked) return;
    if (/\.(apkg|colpkg)$/i.test(picked.name)) {
      // No size limit: the package is read from disk a piece at a time.
      setAnki({ status: 'opening', name: picked.name });
      try {
        const mod = await import('../lib/anki/importAnki');
        const opened = await mod.openAnki(picked);
        if (token === pickToken.current) setAnki({ status: 'ready', name: picked.name, opened, mod });
      } catch (err) {
        if (token !== pickToken.current) return;
        setAnki(null);
        setFileError(ankiErrorText(err));
      }
      return;
    }
    const isJson = /\.json$/i.test(picked.name);
    if (picked.size > (isJson ? BACKUP_MAX_BYTES : TEXT_MAX_BYTES)) {
      setFileError(`This file is too big to import (the limit is ${isJson ? 50 : 10} MB).`);
      return;
    }
    try {
      setFile({ name: picked.name, text: await picked.text() });
    } catch {
      setFileError('This file couldn’t be read. Try saving it again, or paste the text instead.');
    }
  }

  const counts = plan?.counts;
  const total = counts ? counts.cards : 0;
  const canImport = !!counts && (total > 0 || (!!backup && counts.decks > 0)) && !busy;
  const errorText = fileError ?? backupError;

  /** Topmost Anki decks, in the order the preview lists them. */
  const ankiRoots = ankiReady ? ankiReady.opened.conv.decks.filter((d) => !d.parentKey) : [];

  async function saveAnkiPictures(ready: Extract<AnkiState, { status: 'ready' }>) {
    if (saved.current) return saved.current;
    setBusy(true);
    setSaving({ done: 0, total: ready.opened.conv.images.size });
    try {
      const result = await ready.mod.saveAnkiImages(ready.opened, (done, total) => setSaving({ done, total }));
      saved.current = { result, mod: ready.mod, imported: false };
      return saved.current;
    } finally {
      setSaving(null);
      setBusy(false);
    }
  }

  function finishAnki(ready: Extract<AnkiState, { status: 'ready' }>, studyPlan?: StudyPlan) {
    const s = saved.current;
    if (!s) return;
    const fullBackup = ready.mod.ankiBackup(ready.opened, { sizes: s.result.sizes, studyPlan });
    const result = importData(planBackupImport(data, fullBackup, { today: todayKey(), now: Date.now(), keepProgress: false }));
    s.imported = true;
    const failed = s.result.failed ? ` ${plural(s.result.failed, 'picture')} couldn’t be saved.` : '';
    showToast(`Added ${plural(result.cards, 'card')} from Anki.${failed}`, s.result.failed ? { tone: 'error' } : {});
    if (studyPlan) ding();
    onDone();
    const root = ready.mod.rootIds(ready.opened)[0];
    if (root && result.cards) navigate(`/decks/${root}`);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!plan || !canImport) return;
    if (ankiReady) {
      await saveAnkiPictures(ankiReady);
      if (onNext) {
        const ready = ankiReady;
        onNext({ count: total, deckName: ankiRoots.map((d) => d.name).join(' and '), finish: (studyPlan) => finishAnki(ready, studyPlan) });
      } else finishAnki(ankiReady);
      return;
    }
    if (toNewDeck && !backup && !deckName.trim()) {
      setNameError('Give the new deck a name.');
      document.getElementById(ids.name)?.focus();
      return;
    }
    const asksPlan = !!onNext && toNewDeck && !backup;
    if (asksPlan) {
      const chosen = plan;
      onNext({ count: total, deckName: deckName.trim(), finish: (studyPlan) => void finish(chosen, studyPlan) });
      return;
    }
    await finish(plan);
  }

  async function finish(chosen: NonNullable<typeof plan>, studyPlan?: StudyPlan) {
    setBusy(true);
    let imagesFailed = 0;
    if (backup) imagesFailed = (await writeBackupImages(backup)).failed;
    const result = importData(chosen, { studyPlan });
    const added = result.cards ? `Added ${plural(result.cards, 'card')}.` : `Added ${plural(result.decks, 'deck')}.`;
    const skipped = result.duplicates ? ` Skipped ${plural(result.duplicates, 'duplicate')}.` : '';
    const images = imagesFailed ? ` ${plural(imagesFailed, 'card image')} couldn’t be saved.` : '';
    showToast(`${added}${skipped}${images}`, imagesFailed ? { tone: 'error' } : {});
    if (studyPlan) ding();
    onDone();
    if (!backup && toNewDeck && result.deckId) navigate(`/decks/${result.deckId}`);
  }

  const rows = plan?.cards.slice(0, PREVIEW_ROWS) ?? [];
  const backupDecks = backup && !ankiReady ? backup.decks : [];
  const ankiCounts = useMemo(() => {
    const counts = new Map<Id, number>();
    for (const c of plan?.cards ?? []) counts.set(c.deckId, (counts.get(c.deckId) ?? 0) + 1);
    return counts;
  }, [plan]);
  const conv = ankiReady?.opened.conv;
  const deckIdOf = (key: string) => ankiReady?.opened.deckIds.get(key) ?? '';
  const sameName = ankiRoots.filter((r) => data.decks.some((d) => !d.parentId && d.name === r.name)).map((r) => `“${r.name}”`);
  const overAccount = account.status === 'signed-in' ? data.cards.length + total - ACCOUNT_CARD_LIMIT : 0;

  return (
    <form className="dialog-form" onSubmit={submit} noValidate>
      <Segmented
        label="Import from"
        value={source}
        options={[
          ['file', 'File'],
          ['paste', 'Paste text'],
        ]}
        onChange={(v) => {
          setSource(v);
          setTermSep(null);
          setCardSep(null);
        }}
      />

      {source === 'file' ? (
        <div className="field">
          <label className="field-label" htmlFor={ids.file}>
            Choose a file
          </label>
          <input
            id={ids.file}
            className="input"
            type="file"
            accept=".apkg,.colpkg,.json,.txt,.csv,.tsv"
            aria-invalid={errorText ? true : undefined}
            aria-describedby={`${ids.file}-hint${errorText ? ` ${ids.fileError}` : ''}`}
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
          <p id={`${ids.file}-hint`} className="field-hint">
            An Anki deck (.apkg), a Capi’s Deck backup (.json), or cards as CSV, TSV or text.
          </p>
          {errorText && (
            <p id={ids.fileError} className="field-error">
              {errorText}
            </p>
          )}
        </div>
      ) : (
        <div className="field">
          <label className="field-label" htmlFor={ids.paste}>
            Paste your cards
          </label>
          <textarea
            id={ids.paste}
            className="textarea"
            rows={6}
            value={pasted}
            placeholder={'One card per line, for example:\nmitochondria\tthe cell’s power plant'}
            aria-invalid={pasteTooBig ? true : undefined}
            aria-describedby={pasteTooBig ? ids.pasteError : undefined}
            onChange={(e) => setPasted(e.target.value)}
          />
          {pasteTooBig && (
            <p id={ids.pasteError} className="field-error">
              That’s too much text to import at once (the limit is 10 MB).
            </p>
          )}
        </div>
      )}

      {ankiOpening && (
        <p className="field-hint" role="status">
          Opening your Anki deck…
        </p>
      )}

      {ankiReady && conv && (
        <>
          <div className="field">
            <span className="field-label">From Anki</span>
            <ul className="import-decks">
              {ankiRoots.map((root) => (
                <li key={root.key}>
                  <strong>{root.name}</strong>
                  {(ankiCounts.get(deckIdOf(root.key)) || !conv.decks.some((d) => d.parentKey === root.key)) && (
                    <span className="muted"> · {plural(ankiCounts.get(deckIdOf(root.key)) ?? 0, 'card')}</span>
                  )}
                  {conv.decks.some((d) => d.parentKey === root.key) && (
                    <ul>
                      {conv.decks
                        .filter((d) => d.parentKey === root.key)
                        .map((d) => (
                          <li key={d.key}>
                            {d.name} <span className="muted">· {plural(ankiCounts.get(deckIdOf(d.key)) ?? 0, 'card')}</span>
                          </li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
          {deckId && <p className="field-hint">An Anki deck comes in as its own deck, not into this one.</p>}
        </>
      )}

      {backup && !ankiReady && (
        <>
          <p className="field-hint">
            A backup restores decks, cards, card images and study progress; study history, notes and settings aren’t part of it.
            {deckId && ' It adds its own decks, not cards into this deck.'}
          </p>
          <label className="check">
            <input type="checkbox" checked={keepProgress} onChange={(e) => setKeepProgress(e.target.checked)} />
            Keep study progress
          </label>
          {backupDecks.length > 0 && (
            <div className="field">
              <span className="field-label">Decks in this file</span>
              <ul className="import-notes">
                {backupDecks.slice(0, 10).map((d, i) => (
                  <li key={`${d.id}-${i}`}>{d.name}</li>
                ))}
                {backupDecks.length > 10 && <li>and {backupDecks.length - 10} more</li>}
              </ul>
            </div>
          )}
        </>
      )}

      {textMode && (
        <>
          <Segmented<SepKind>
            label="Between term and definition"
            value={kindOf(options.termSep)}
            options={[
              ['tab', 'Tab'],
              ['comma', 'Comma'],
              ['semicolon', 'Semicolon'],
              ['custom', 'Custom'],
            ]}
            onChange={(v) => setTermSep(v === 'custom' ? { custom: '' } : (v as TermSep))}
          />
          {typeof options.termSep === 'object' && (
            <div className="field">
              <label className="field-label" htmlFor={ids.custom}>
                Custom separator between term and definition
              </label>
              <input
                id={ids.custom}
                className="input"
                value={options.termSep.custom}
                placeholder="For example, a space, dash and space"
                autoComplete="off"
                onChange={(e) => setTermSep({ custom: e.target.value })}
              />
            </div>
          )}
          <Segmented<SepKind>
            label="Between cards"
            value={kindOf(options.cardSep)}
            options={[
              ['newline', 'New line'],
              ['semicolon', 'Semicolon'],
              ['blankline', 'Blank line'],
              ['custom', 'Custom'],
            ]}
            onChange={(v) => setCardSep(v === 'custom' ? { custom: '' } : (v as CardSep))}
          />
          {typeof options.cardSep === 'object' && (
            <div className="field">
              <label className="field-label" htmlFor={ids.customCard}>
                Custom separator between cards
              </label>
              <input
                id={ids.customCard}
                className="input"
                value={options.cardSep.custom}
                autoComplete="off"
                onChange={(e) => setCardSep({ custom: e.target.value })}
              />
            </div>
          )}

          {deckId ? (
            <p className="field-hint">The cards go into “{targetDeck?.name ?? 'this deck'}”.</p>
          ) : (
            <div className="field">
              <label className="field-label" htmlFor={ids.dest}>
                Add the cards to
              </label>
              <select id={ids.dest} className="select" value={dest} onChange={(e) => setDest(e.target.value)}>
                <option value={NEW_DECK}>New deck</option>
                {deckOptions.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {toNewDeck && (
            <div className="field">
              <label className="field-label" htmlFor={ids.name}>
                New deck name
              </label>
              <input
                id={ids.name}
                className="input"
                value={deckName}
                maxLength={NAME_MAX}
                autoComplete="off"
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? ids.nameError : undefined}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
              />
              {nameError && (
                <p id={ids.nameError} className="field-error">
                  {nameError}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {counts && (
        <div className="field">
          <p role="status">{summary(counts, parsed?.unreadable ?? [], !!backup)}</p>
          {conv && (
            <ul className="import-notes">
              <li>Every card starts as new: your Anki study progress doesn’t come over.</li>
              {conv.images.size > 0 && (
                <li>
                  {plural(conv.images.size, 'picture')} come with the cards. They’re saved in this browser only, so your other devices, and friends you share the deck with, see “Picture isn’t in this browser” instead.
                </li>
              )}
              {conv.skipped.sounds > 0 && <li>{plural(conv.skipped.sounds, 'sound')} left out; sounds aren’t supported yet.</li>}
              {conv.skipped.images > 0 && <li>{plural(conv.skipped.images, 'picture')} weren’t in the file and are left out.</li>}
              {conv.mergedDecks > 0 && (
                <li>
                  {plural(conv.mergedDecks, 'deeper Anki deck')} {conv.mergedDecks === 1 ? 'goes' : 'go'} into the sub deck above it, since Capi’s Deck has one level of sub decks.
                </li>
              )}
              {conv.skipped.empty > 0 && <li>{plural(conv.skipped.empty, 'card')} with an empty front left out.</li>}
              {conv.skipped.tooLong > 0 && <li>{plural(conv.skipped.tooLong, 'card')} over 20,000 characters on a side left out.</li>}
              {conv.skipped.overLimit > 0 && (
                <li>This deck is big: the first {conv.cards.length.toLocaleString()} cards are imported and {conv.skipped.overLimit.toLocaleString()} more are left out.</li>
              )}
              {sameName.length > 0 && <li>You already have {listNames(sameName)}; this adds another deck with the same name.</li>}
              {overAccount > 0 && (
                <li>Your account syncs up to {ACCOUNT_CARD_LIMIT.toLocaleString()} cards, so {plural(Math.min(overAccount, total), 'card')} will stay on this device only.</li>
              )}
            </ul>
          )}
          {(parsed?.anki?.mediaDropped || parsed?.extraColumns || (backup?.skipped.images && !ankiReady)) ? (
            <ul className="import-notes">
              {!!parsed?.anki?.mediaDropped && (
                <li>{plural(parsed.anki.mediaDropped, 'image or sound', 'images and sounds')} left out; only text is imported.</li>
              )}
              {!!parsed?.extraColumns && <li>Only the first two columns are used; {plural(parsed.extraColumns, 'more column')} ignored.</li>}
              {!!backup?.skipped.images && <li>{plural(backup.skipped.images, 'image')} in the file couldn’t be read.</li>}
            </ul>
          ) : null}
          {rows.length > 0 && (
            <div className="import-preview">
              <table>
                <caption className="visually-hidden">
                  {rows.length < total ? `First ${rows.length} of ${total} cards` : 'Cards to import'}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Front</th>
                    <th scope="col">Back</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id}>
                      <td>{previewCell(c, 'front')}</td>
                      <td>{previewCell(c, 'back')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {saving && (
        <div className="field" role="status">
          <p className="field-hint">
            Saving pictures: {saving.done.toLocaleString()} of {saving.total.toLocaleString()}
          </p>
          <div className="progress-track" aria-hidden="true">
            <div className="progress-fill" style={{ width: `${saving.total ? (saving.done / saving.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={!canImport}>
          {saving
            ? 'Saving pictures…'
            : onNext && (ankiReady || (toNewDeck && !backup))
            ? 'Next'
            : backup && total === 0 && counts && counts.decks > 0
              ? `Import ${plural(counts.decks, 'deck')}`
              : `Import ${plural(total, 'card')}`}
        </button>
      </div>
    </form>
  );
}
